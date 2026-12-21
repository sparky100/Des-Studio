// Publishing RPC integration tests (ADR-022/ADR-025) against local Supabase.
// Automates the checks supabase/migrations/README.md lists as manual:
// draft invisibility, owner-only publish, anon payload whitelist + registers +
// schedules snapshot, published-release immutability, withdraw/unpublish/delete.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabase } from "../../../src/db/supabase.js";
import {
  createVersion,
  fetchModels,
  saveModel,
  saveModelSchedule,
} from "../../../src/db/models.js";
import {
  deletePublishedModel,
  getPublishedSettings,
  listPublishedModelsForOwner,
  publishModel,
  savePublishedSettings,
  unpublishPublishedModel,
  withdrawPublishedModel,
} from "../../../src/db/published.js";
import {
  anonClient,
  cleanupAccounts,
  createAccount,
  sampleModel,
  serviceClient,
  signIn,
  signInClient,
} from "./support/harness.js";

const service = serviceClient();
const anon = anonClient();

let owner, other, ownerClient, otherClient;
let model, schedule, version;
let versionModelJson;

beforeAll(async () => {
  owner = await createAccount(service, "pub-owner", "Publish Owner");
  other = await createAccount(service, "pub-other", "Other User");
  await signInClient(supabase, owner);
  ownerClient = await signIn(owner);
  otherClient = await signIn(other);

  const saved = await saveModel(sampleModel("Publishing source model"), owner.id);
  model = saved;

  schedule = await saveModelSchedule({
    modelId: model.id,
    name: "Publish timetable",
    scheduleJson: [{ eventId: "b_arrive", rows: [{ time: 30 }, { time: 60 }] }],
    isDefault: true,
  }, owner.id);

  versionModelJson = {
    schemaVersion: 1,
    entityTypes: [
      { id: "et_job", name: "Job", role: "customer", count: 0, attrDefs: [] },
      { id: "et_machine", name: "Machine", role: "server", count: 1, attrDefs: [] },
    ],
    stateVariables: [],
    bEvents: [
      {
        id: "b_arrive", name: "Arrive", scheduledTime: "0", effect: "ARRIVE(Job, Jobs)",
        schedules: [{
          eventId: "b_arrive", dist: "Schedule", distParams: {},
          scheduleRef: schedule.id,
        }],
      },
      { id: "b_done", name: "Done", scheduledTime: "9999", effect: "COMPLETE()", schedules: [] },
    ],
    cEvents: [],
    queues: [{ id: "q", name: "Jobs", customerType: "Job", discipline: "FIFO" }],
    containerTypes: [], distances: [], skills: {}, goals: [], sections: [],
    graph: { nodes: [], edges: [] },
    experimentDefaults: { maxSimTime: 120, warmupPeriod: 10, replications: 2 },
    timeUnit: "minutes",
    epoch: "",
    dataSources: [{ type: "should-be-scrubbed" }],
    evidence: [{ id: "ev_1", name: "Arrival evidence", type: "data", description: "measured" }],
    assumptions: [{ id: "as_1", name: "FIFO", text: "Jobs are served first in first out." }],
    backingLinks: [{ id: "bl_1", recordType: "evidence", recordId: "ev_1", targetType: "b_event", targetId: "b_arrive" }],
    // Owner-private metadata that must NEVER appear in the public payload:
    access: { [other.id]: "editor" },
    owner_id: owner.id,
    tags: ["internal-tag"],
    notes: "internal notes",
  };

  version = await createVersion(model.id, owner.id, {
    version: 1,
    name: "Release 1",
    notes: "First public release",
    modelJson: versionModelJson,
    isStructural: true,
  });
}, 60000);

afterAll(async () => {
  await supabase.auth.signOut().catch(() => {});
  await cleanupAccounts(service, [owner, other]);
});

async function anonGetPublished(modelId) {
  const { data, error } = await anon.rpc("get_published_model", { p_model_id: modelId });
  if (error) throw new Error(error.message);
  return data ?? null;
}

async function anonListPublished(search) {
  const { data, error } = await anon.rpc("list_published_models", {
    p_category: null, p_search: search, p_limit: 20,
  });
  if (error) throw new Error(error.message);
  return data || [];
}

describe("publishing RPCs", () => {
  it("keeps saved settings as a private draft until publish_model is called", async () => {
    expect(await getPublishedSettings(model.id)).toBeNull();

    const draft = await savePublishedSettings(model.id, owner.id, {
      title: "Published Integration Model",
      summary: "A public summary",
      description: "Longer public description",
      category: "logistics",
      licence: "mit",
      releasedVersionId: version.id,
      releaseNotes: "First release notes",
      showEvidenceRegister: true,
      exposedParams: [{ path: "queues[0].capacity" }],
    });
    expect(draft.status).toBe("draft");
    expect(draft.ownerId).toBe(owner.id);
    expect(draft.title).toBe("Published Integration Model");

    // Draft invisible to anonymous public RPCs and direct table reads.
    expect(await anonGetPublished(model.id)).toBeNull();
    expect(await anonListPublished("Published Integration Model")).toEqual([]);
    const anonTable = await anon.from("published_models").select("id").eq("model_id", model.id);
    expect(anonTable.data || []).toEqual([]);
    const otherTable = await otherClient.from("published_models").select("id").eq("model_id", model.id);
    expect(otherTable.data || []).toEqual([]);
  });

  it("publishes only for the owner and builds the anonymous payload from the whitelist", async () => {
    // Non-owner cannot publish.
    const denied = await otherClient.rpc("publish_model", { p_model_id: model.id });
    expect(denied.error).toBeTruthy();

    const published = await publishModel(model.id, owner.id);
    expect(published.status).toBe("published");
    expect(published.publishedAt).toBeTruthy();

    const payload = await anonGetPublished(model.id);
    expect(payload).toBeTruthy();
    expect(payload).toMatchObject({
      model_id: model.id,
      title: "Published Integration Model",
      summary: "A public summary",
      description: "Longer public description",
      category: "logistics",
      licence: "mit",
      author: "Publish Owner",
      released_version_id: version.id,
      released_version: 1,
      release_notes: "First release notes",
      show_evidence_register: true,
      exposed_params: [{ path: "queues[0].capacity" }],
    });
    expect(payload.published_at).toBeTruthy();

    // Whitelisted model fields only.
    expect(payload.model.entityTypes).toEqual(versionModelJson.entityTypes);
    expect(payload.model.bEvents).toHaveLength(2);
    expect(payload.model.dataSources).toEqual([]);
    for (const secret of ["access", "owner_id", "ownerId", "tags", "notes", "evidence", "assumptions", "backingLinks"]) {
      expect(payload.model).not.toHaveProperty(secret);
      expect(payload).not.toHaveProperty(secret);
    }

    // Registers present only because show_evidence_register is true.
    expect(payload.registers.evidence).toEqual(versionModelJson.evidence);
    expect(payload.registers.assumptions).toEqual(versionModelJson.assumptions);
    expect(payload.registers.backingLinks).toEqual(versionModelJson.backingLinks);

    // Schedule snapshot travels with the release.
    expect(payload.schedules).toEqual([
      expect.objectContaining({
        id: schedule.id,
        name: "Publish timetable",
        isDefault: true,
        scheduleJson: [{ eventId: "b_arrive", rows: [{ time: 30 }, { time: 60 }] }],
      }),
    ]);

    const listing = await anonListPublished("Published Integration");
    expect(listing.map(row => row.model_id)).toContain(model.id);
    const row = listing.find(entry => entry.model_id === model.id);
    expect(row.title).toBe("Published Integration Model");
    expect(row.author).toBe("Publish Owner");
    expect(row).not.toHaveProperty("model");

    // Owner sees their published row listed.
    expect((await listPublishedModelsForOwner(owner.id)).map(r => r.modelId)).toContain(model.id);
  });

  it("keeps the published payload immutable when the model or schedule changes afterwards", async () => {
    // Editing the model's working copy does not alter the public payload.
    const current = (await fetchModels(owner.id)).find(m => m.id === model.id);
    await saveModel({ ...current, name: "Renamed after publish" }, owner.id);
    const afterModelEdit = await anonGetPublished(model.id);
    expect(afterModelEdit.title).toBe("Published Integration Model");
    expect(afterModelEdit.model.entityTypes).toEqual(versionModelJson.entityTypes);

    // Editing a timetable row after publication does not change the snapshot.
    await saveModelSchedule({
      id: schedule.id,
      modelId: model.id,
      name: "Publish timetable edited",
      scheduleJson: [{ eventId: "b_arrive", rows: [{ time: 999 }] }],
      isDefault: true,
    }, owner.id);
    const afterScheduleEdit = await anonGetPublished(model.id);
    expect(afterScheduleEdit.schedules[0].scheduleJson).toEqual([
      { eventId: "b_arrive", rows: [{ time: 30 }, { time: 60 }] },
    ]);

    // Owner cannot tamper with public_payload (the trigger restores OLD's value).
    const tamper = await ownerClient
      .from("published_models")
      .update({ public_payload: { hijacked: true } })
      .eq("model_id", model.id)
      .select("public_payload");
    expect(tamper.error).toBeNull();
    expect(tamper.data?.[0]?.public_payload).not.toEqual({ hijacked: true });
    expect((await anonGetPublished(model.id)).title).toBe("Published Integration Model");
  });

  it("respects show_evidence_register on republish (registers withheld when false)", async () => {
    await savePublishedSettings(model.id, owner.id, {
      title: "Published Integration Model",
      releasedVersionId: version.id,
      showEvidenceRegister: false,
    });
    const republished = await publishModel(model.id, owner.id);
    expect(republished.showEvidenceRegister).toBe(false);

    const payload = await anonGetPublished(model.id);
    expect(payload.show_evidence_register).toBe(false);
    expect(payload.registers).toBeNull();
  });

  it("withdraw / unpublish hide the page with the same null answer; republish restores it; delete removes the row", async () => {
    const withdrawn = await withdrawPublishedModel(model.id, owner.id);
    expect(withdrawn.status).toBe("withdrawn");
    expect(withdrawn.publishedAt).toBeNull();
    expect(await anonGetPublished(model.id)).toBeNull();
    expect((await anonListPublished("Published Integration")).some(r => r.model_id === model.id)).toBe(false);

    const unpub = await unpublishPublishedModel(model.id, owner.id);
    expect(unpub.status).toBe("draft");
    expect(await anonGetPublished(model.id)).toBeNull();

    // Going live must go through publish_model(), not a direct status update.
    const directPublish = await ownerClient
      .from("published_models")
      .update({ status: "published" })
      .eq("model_id", model.id)
      .select("status");
    expect(directPublish.error).toBeTruthy();

    const republished = await publishModel(model.id, owner.id);
    expect(republished.status).toBe("published");
    expect(await anonGetPublished(model.id)).toBeTruthy();

    await deletePublishedModel(model.id, owner.id);
    expect(await getPublishedSettings(model.id)).toBeNull();
    expect(await anonGetPublished(model.id)).toBeNull();
  });
});
