// Real src/db/models.js (+ published.js) round-trips against local Supabase.
// No global Supabase mock: the app singleton is signed in as a real GoTrue user
// and every call hits PostgREST/Postgres with the actual RLS policies.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabase } from "../../../src/db/supabase.js";
import {
  archiveRun,
  buildSchedulesMap,
  cloneExperiment,
  createShareLink,
  createVersion,
  deleteExperiment,
  deleteModel,
  deleteModelSchedule,
  deleteSimulationRun,
  deleteStudy,
  deleteVersion,
  extractInlineSchedule,
  fetchExperiments,
  fetchModelSchedule,
  fetchModelSchedules,
  fetchModels,
  fetchRunHistory,
  fetchUserSettings,
  getNextVersion,
  getRun,
  getRunResultsJson,
  getShareLink,
  getStudy,
  getVersion,
  listShareLinks,
  listStudies,
  listVersions,
  revokeShareLink,
  saveExperiment,
  saveModel,
  saveModelSchedule,
  saveSimulationRun,
  saveStudy,
  saveUserSettings,
  setAccess,
  setDefaultSchedule,
  setVisibility,
  unarchiveRun,
  updateExperiment,
  updateModelTags,
  updateRunLabel,
  updateRunTags,
} from "../../../src/db/models.js";
import {
  cleanupAccounts,
  createAccount,
  createSignedInAccount,
  sampleModel,
  sampleRunResult,
  serviceClient,
  signInClient,
} from "./support/harness.js";

const service = serviceClient();
let owner, other;
let ownerModelId, ownerPrivateModelId;
let runId;

beforeAll(async () => {
  owner = await createAccount(service, "db-owner", "DB Owner");
  other = await createAccount(service, "db-other", "DB Other");
  await signInClient(supabase, owner);
}, 60000);

afterAll(async () => {
  await supabase.auth.signOut().catch(() => {});
  await cleanupAccounts(service, [owner, other]);
});

describe("models.js round-trips against real Postgres/RLS", () => {
  it("saves, fetches, updates, and preserves visibility/access/tags on models", async () => {
    const saved = await saveModel(sampleModel("Wrapper roundtrip model"), owner.id);
    expect(saved.id).toBeTruthy();
    ownerModelId = saved.id;

    const privateSaved = await saveModel(sampleModel("Private wrapper model"), owner.id);
    ownerPrivateModelId = privateSaved.id;

    let listed = await fetchModels(owner.id);
    expect(listed.map(m => m.id)).toEqual(expect.arrayContaining([ownerModelId, ownerPrivateModelId]));

    await setVisibility(ownerModelId, "public", owner.id);
    await setAccess(ownerModelId, { [other.id]: "viewer" }, owner.id);
    await updateModelTags(ownerModelId, owner.id, ["integration", "roundtrip"]);

    listed = await fetchModels(owner.id);
    const owned = listed.find(m => m.id === ownerModelId);
    expect(owned.visibility).toBe("public");
    expect(owned.access).toEqual({ [other.id]: "viewer" });
    expect(owned.tags).toEqual(["integration", "roundtrip"]);

    // Saving an edited fetched model must not reset visibility/access behind the owner's back.
    const renamed = await saveModel({ ...owned, name: "Wrapper roundtrip renamed" }, owner.id);
    expect(renamed.name).toBe("Wrapper roundtrip renamed");
    expect(renamed.visibility).toBe("public");
    expect(renamed.access).toEqual({ [other.id]: "viewer" });
  });

  it("round-trips user settings per user", async () => {
    const saved = await saveUserSettings(owner.id, { theme: "light", panel: "cards" }, 2);
    expect(saved.schemaVersion).toBe(2);
    expect(saved.settings.theme).toBe("light");
    expect(saved.settings.panel).toBe("cards");

    const loaded = await fetchUserSettings(owner.id);
    expect(loaded.schemaVersion).toBe(2);
    expect(loaded.settings.theme).toBe("light");
    expect(loaded.settings.panel).toBe("cards");

    const otherDefaults = await fetchUserSettings(other.id);
    expect(otherDefaults.settings.theme).not.toBe("light");
  });

  it("round-trips simulation runs, labels, tags, archive state and immutability", async () => {
    runId = await saveSimulationRun(ownerModelId, owner.id, sampleRunResult(), {
      runLabel: "Roundtrip Run",
      seed: 7,
      replications: 1,
      maxTime: 20,
      warmupPeriod: 0,
      batchStatus: "complete",
    });
    expect(runId).toBeTruthy();

    let history = await fetchRunHistory(ownerModelId);
    let row = history.find(r => r.id === runId);
    expect(row).toMatchObject({ run_label: "Roundtrip Run", total_arrived: 4, total_served: 3, total_reneged: 1 });

    const fetched = await getRun(runId);
    expect(fetched.id).toBe(runId);
    expect(fetched.summary?.total ?? fetched.results_json?.summary?.total).toBe(4);
    const resultsJson = await getRunResultsJson(runId);
    expect(resultsJson).toBeTruthy();

    await updateRunLabel(runId, owner.id, "Renamed Run");
    await updateRunTags(runId, owner.id, ["smoke"]);
    history = await fetchRunHistory(ownerModelId);
    row = history.find(r => r.id === runId);
    expect(row.run_label).toBe("Renamed Run");
    expect(row.tags).toEqual(["smoke"]);

    await archiveRun(runId, owner.id);
    expect((await fetchRunHistory(ownerModelId)).some(r => r.id === runId)).toBe(false);
    expect((await fetchRunHistory(ownerModelId, { archived: true })).some(r => r.id === runId)).toBe(true);
    await unarchiveRun(runId, owner.id);
    expect((await fetchRunHistory(ownerModelId)).some(r => r.id === runId)).toBe(true);

    // Immutable results_json cannot be rewritten after insert.
    const tamper = await supabase
      .from("simulation_runs")
      .update({ results_json: { summary: { total: 999 } } })
      .eq("id", runId);
    expect(tamper.error).toBeTruthy();
  });

  it("round-trips model versions and keeps latest_version in sync", async () => {
    expect(await getNextVersion(ownerModelId)).toBe(1);
    const v1 = await createVersion(ownerModelId, owner.id, {
      version: 1,
      name: "Baseline",
      notes: "first",
      modelJson: { schemaVersion: 1, entityTypes: [], bEvents: [], cEvents: [], queues: [] },
      isStructural: true,
    });
    expect(v1.version).toBe(1);
    expect(v1.id).toBeTruthy();

    expect(await getNextVersion(ownerModelId)).toBe(2);
    const v2 = await createVersion(ownerModelId, owner.id, {
      version: 2,
      name: "Second",
      notes: "second",
      modelJson: { schemaVersion: 1, entityTypes: [], bEvents: [], cEvents: [], queues: [] },
      isStructural: false,
    });

    const versions = await listVersions(ownerModelId);
    expect(versions.map(v => v.version)).toEqual([2, 1]);
    expect((await getVersion(ownerModelId, 1)).name).toBe("Baseline");

    const modelRows = await service.from("des_models").select("latest_version").eq("id", ownerModelId).single();
    expect(modelRows.data.latest_version).toBe(2);

    await deleteVersion(ownerModelId, v2.id, owner.id);
    const afterDelete = await service.from("des_models").select("latest_version").eq("id", ownerModelId).single();
    expect(afterDelete.data.latest_version).toBe(1);
  });

  it("round-trips model schedules, default switching, deletion and inline extraction", async () => {
    const scheduleJson = [{ eventId: "b_arrive", rows: [{ time: 1 }, { time: 3 }] }];
    const first = await saveModelSchedule({
      modelId: ownerModelId,
      name: "Timetable A",
      description: "Morning service",
      scheduleJson,
      isDefault: true,
    }, owner.id);
    expect(first.id).toBeTruthy();

    let schedules = await fetchModelSchedules(ownerModelId);
    expect(schedules.map(s => s.id)).toContain(first.id);
    expect((await fetchModelSchedule(first.id)).scheduleJson).toEqual(scheduleJson);

    const map = buildSchedulesMap([first]);
    expect(map[first.id]).toEqual({ eventId: "b_arrive", rows: scheduleJson[0].rows });
    expect(map[`${first.id}:b_arrive`]).toEqual({ eventId: "b_arrive", rows: scheduleJson[0].rows });

    const second = await saveModelSchedule({
      modelId: ownerModelId,
      name: "Timetable B",
      scheduleJson: [{ eventId: "b_arrive", rows: [{ time: 5 }] }],
      isDefault: false,
    }, owner.id);
    await setDefaultSchedule(second.id, ownerModelId);
    schedules = await fetchModelSchedules(ownerModelId);
    expect(schedules.find(s => s.id === second.id).isDefault).toBe(true);
    expect(schedules.find(s => s.id === first.id).isDefault).toBe(false);

    const deleted = await deleteModelSchedule(second.id, owner.id);
    expect(deleted.ok).toBe(true);
    expect((await fetchModelSchedules(ownerModelId)).some(s => s.id === second.id)).toBe(false);

    const inlineModel = {
      id: ownerModelId,
      bEvents: [{
        id: "b_inline",
        schedules: [{ eventId: "b_inline", dist: "Fixed", distParams: { value: "1" }, rows: [{ time: 2, attrs: {} }] }],
      }],
    };
    const extracted = await extractInlineSchedule(inlineModel, owner.id, "Extracted timetable");
    expect(extracted.savedSchedule).toBeTruthy();
    expect(extracted.updatedBEvents[0].schedules[0].scheduleRef).toBe(extracted.savedSchedule.id);
    expect(extracted.updatedBEvents[0].schedules[0].rows).toEqual([]);
  });

  it("round-trips studies, study points and experiments", async () => {
    const definition = { name: "Roundtrip study", planType: "grid1d", runBudget: { replicationsPerPoint: 2 } };
    const points = [
      { pointIndex: 0, params: { x: 1 }, replications: 2, metrics: { avgWait: 1.25 }, feasible: true, seed: 10 },
      { pointIndex: 1, params: { x: 2 }, replications: 2, metrics: { avgWait: 2.5 }, feasible: true, seed: 11 },
    ];
    const study = await saveStudy(ownerModelId, owner.id, definition, points, "complete");
    expect(study.id).toBeTruthy();
    expect(study.definition.name).toBe("Roundtrip study");
    expect(study.status).toBe("complete");

    const loadedStudy = await getStudy(study.id);
    expect(loadedStudy.legacy).toBe(false);
    expect(loadedStudy.points).toHaveLength(2);
    expect(loadedStudy.points[0].params).toEqual({ x: 1 });
    expect(loadedStudy.points[1].metrics).toEqual({ avgWait: 2.5 });

    const listed = await listStudies(ownerModelId);
    expect(listed.find(s => s.id === study.id)?.name).toBe("Roundtrip study");

    expect((await deleteStudy(study.id, owner.id)).ok).toBe(true);
    await expect(getStudy(study.id)).rejects.toBeTruthy();

    const experiment = await saveExperiment({
      modelId: ownerModelId,
      userId: owner.id,
      name: "Experiment A",
      description: "first",
      config: { seed: 1, replications: 3 },
    });
    expect(experiment.id).toBeTruthy();
    expect((await fetchExperiments(ownerModelId)).map(e => e.id)).toContain(experiment.id);

    const updated = await updateExperiment(experiment.id, { name: "Experiment A2", config: { seed: 2, replications: 4 } });
    expect(updated.name).toBe("Experiment A2");
    expect(updated.config).toEqual({ seed: 2, replications: 4 });

    const cloned = await cloneExperiment(experiment.id, owner.id);
    expect(cloned.name).toBe("Experiment A2 (copy)");
    expect(cloned.config).toEqual({ seed: 2, replications: 4 });

    expect((await deleteExperiment(experiment.id)).ok).toBe(true);
    expect((await deleteExperiment(cloned.id)).ok).toBe(true);
    expect((await fetchExperiments(ownerModelId)).some(e => e.id === experiment.id)).toBe(false);
  });

  it("round-trips share links: create, list, fetch by token, revoke", async () => {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const link = await createShareLink(runId, owner.id, {
      pinnedWidgets: [{ id: "summary" }],
      title: "Roundtrip share",
      expiresAt,
    });
    expect(link.id).toBeTruthy();
    expect(link.token).toBeTruthy();
    expect(link.expiresAt).toBeTruthy();

    const listed = await listShareLinks(ownerModelId);
    const listedLink = listed.find(l => l.id === link.id);
    expect(listedLink.token).toBe(link.token);
    expect(listedLink.isActive).toBe(true);
    expect(listedLink.config.title).toBe("Roundtrip share");

    const fetched = await getShareLink(link.token);
    expect(fetched.share.id).toBe(link.id);
    expect(fetched.run.id).toBe(runId);
    expect(fetched.model.name).toBe("Wrapper roundtrip renamed");

    expect((await revokeShareLink(link.id, owner.id)).ok).toBe(true);
    await expect(getShareLink(link.token)).rejects.toThrow(/revoked/i);
    const afterRevoke = (await listShareLinks(ownerModelId)).find(l => l.id === link.id);
    expect(afterRevoke.isActive).toBe(false);
    expect(afterRevoke.revokedAt).toBeTruthy();
  });

  it("deletes runs and models through owner-scoped wrappers", async () => {
    const tempRunId = await saveSimulationRun(ownerModelId, owner.id, sampleRunResult(), {
      runLabel: "Delete me",
      seed: 9,
      replications: 1,
      maxTime: 20,
    });
    expect((await deleteSimulationRun(tempRunId, owner.id)).ok).toBe(true);
    await expect(getRun(tempRunId)).rejects.toBeTruthy();

    const tempModel = await saveModel(sampleModel("Delete me model"), owner.id);
    const denied = await deleteModel(tempModel.id, other.id);
    expect(denied.ok).toBe(false);
    const removed = await deleteModel(tempModel.id, owner.id);
    expect(removed.ok).toBe(true);
    expect((await fetchModels(owner.id)).some(m => m.id === tempModel.id)).toBe(false);
  });

  it("enforces cross-user isolation through the singleton wrappers", async () => {
    await signInClient(supabase, other);

    const visible = await fetchModels(other.id);
    expect(visible.some(m => m.id === ownerModelId)).toBe(true); // public
    expect(visible.some(m => m.id === ownerPrivateModelId)).toBe(false); // private

    const privateHistory = await fetchRunHistory(ownerPrivateModelId);
    expect(privateHistory).toEqual([]);

    // saveModel throws a clear permission message when RLS filters the UPDATE to zero rows.
    await expect(saveModel({ ...sampleModel("Hijack"), id: ownerPrivateModelId }, other.id))
      .rejects.toThrow(/permission|no longer exists/i);

    const deniedDelete = await deleteModel(ownerPrivateModelId, other.id);
    expect(deniedDelete.ok).toBe(false);

    await expect(setVisibility(ownerPrivateModelId, "public", other.id)).rejects.toBeTruthy();
  });
});
