// Editor collaborator role against real local Supabase.
// Intended: an editor can edit model content and timetables (migration
// 20260827130000_editor_write_access.sql) but cannot escalate the row's
// ownership, visibility or access map (owner-only actions).
//
// The owner-only assertions depend on the guard trigger in
// 20261226100000_guard_des_models_owner_columns.sql: an editor's changes to
// owner_id, visibility and access are put back, so they are asserted on the
// stored row, not on an error. Tracked in Product Spec §7 ("Editor-role writes").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabase } from "../../../src/db/supabase.js";
import {
  deleteModel,
  deleteModelSchedule,
  fetchModels,
  saveModel,
  saveModelSchedule,
  setVisibility,
} from "../../../src/db/models.js";
import {
  TEST_ANON_KEY,
  cleanupAccounts,
  createAccount,
  createSignedInAccount,
  makeClient,
  sampleModel,
  serviceClient,
  signInClient,
} from "./support/harness.js";

const service = serviceClient();
let owner, editor, ownerModel, scheduleModel, escalationModel;

beforeAll(async () => {
  owner = await createSignedInAccount(service, "editor-owner", "Editor Owner");
  editor = await createAccount(service, "editor-collab", "Editor Collaborator");

  const insertModel = async name => {
    const { data, error } = await owner.client
      .from("des_models")
      .insert({
        owner_id: owner.id,
        name,
        visibility: "private",
        access: { [editor.id]: "editor" },
        model_json: { schemaVersion: 1, entityTypes: [], bEvents: [], cEvents: [], queues: [] },
      })
      .select("id, owner_id, name, visibility, access")
      .single();
    if (error) throw new Error(`seed model: ${error.message}`);
    return data;
  };

  ownerModel = await insertModel("Editor writable model");
  scheduleModel = await insertModel("Editor schedule model");
  escalationModel = await insertModel("Editor escalation probe");
}, 60000);

afterAll(async () => {
  await supabase.auth.signOut().catch(() => {});
  await cleanupAccounts(service, [owner, editor]);
});

describe("editor collaborator", () => {
  it("can read a shared model and update its content through the models.js wrapper", async () => {
    await signInClient(supabase, editor);
    const visible = await fetchModels(editor.id);
    expect(visible.map(m => m.id)).toContain(ownerModel.id);

    const fetched = visible.find(m => m.id === ownerModel.id);
    try {
      const saved = await saveModel({ ...fetched, description: "Updated by editor", name: "Edited by editor" }, editor.id);
      expect(saved.id).toBe(ownerModel.id);
      expect(saved.description).toBe("Updated by editor");
      expect(saved.name).toBe("Edited by editor");
    } finally {
      // saveModel currently sends owner_id = caller; restore the fixture owner
      // (the ownership-transfer defect has its own `.fails` test below).
      await service.from("des_models").update({ owner_id: owner.id }).eq("id", ownerModel.id);
    }
  });

  it("can create, update and delete timetables on a shared model", async () => {
    const first = await saveModelSchedule({
      modelId: scheduleModel.id,
      name: "Editor timetable",
      scheduleJson: [{ eventId: "b_arrive", rows: [{ time: 10 }] }],
      isDefault: false,
    }, editor.id);
    expect(first.id).toBeTruthy();
    expect(first.name).toBe("Editor timetable");

    const updated = await saveModelSchedule({
      id: first.id,
      modelId: scheduleModel.id,
      name: "Editor timetable v2",
      scheduleJson: [{ eventId: "b_arrive", rows: [{ time: 20 }] }],
      isDefault: true,
    }, editor.id);
    expect(updated.name).toBe("Editor timetable v2");

    const deleted = await deleteModelSchedule(first.id, editor.id);
    expect(deleted.ok).toBe(true);
  });

  it("is blocked from owner-only wrapper actions (delete model, change visibility)", async () => {
    const deleted = await deleteModel(ownerModel.id, editor.id);
    expect(deleted.ok).toBe(false);

    await expect(setVisibility(ownerModel.id, "public", editor.id)).rejects.toThrow(/permission|no longer exists/i);
  });

  it("does not transfer ownership when an editor saves through saveModel", async () => {
    await signInClient(supabase, editor);
    const fetched = (await fetchModels(editor.id)).find(m => m.id === escalationModel.id);
    try {
      await saveModel({ ...sampleModel("Editor content edit"), ...fetched, description: "keep owner" }, editor.id);
      const row = await service.from("des_models").select("owner_id").eq("id", escalationModel.id).single();
      expect(row.data.owner_id).toBe(owner.id);
    } finally {
      // Keep the fixture owned by the original owner even while the defect exists.
      await service.from("des_models").update({ owner_id: owner.id }).eq("id", escalationModel.id);
    }
  });

  it("cannot change owner, visibility or access through a direct table update", async () => {
    const direct = makeClient(TEST_ANON_KEY);
    await signInClient(direct, editor);
    try {
      await direct
        .from("des_models")
        .update({
          owner_id: editor.id,
          description: "editor content edit still allowed",
          visibility: "public",
          access: { [editor.id]: "editor", [owner.id]: "owner" },
        })
        .eq("id", escalationModel.id);
      const row = await service
        .from("des_models")
        .select("owner_id, visibility, access, description")
        .eq("id", escalationModel.id)
        .single();
      expect(row.data.owner_id).toBe(owner.id);
      expect(row.data.visibility).toBe("private");
      expect(row.data.access).toEqual({ [editor.id]: "editor" });
      expect(row.data.description).toBe("editor content edit still allowed");
    } finally {
      await service
        .from("des_models")
        .update({ owner_id: owner.id, visibility: "private", access: { [editor.id]: "editor" } })
        .eq("id", escalationModel.id);
    }
  });

  it("lets the owner still change visibility and access", async () => {
    await owner.client
      .from("des_models")
      .update({ visibility: "public", access: { [editor.id]: "viewer" } })
      .eq("id", escalationModel.id);
    const row = await service.from("des_models").select("visibility, access").eq("id", escalationModel.id).single();
    try {
      expect(row.data.visibility).toBe("public");
      expect(row.data.access).toEqual({ [editor.id]: "viewer" });
    } finally {
      await service
        .from("des_models")
        .update({ visibility: "private", access: { [editor.id]: "editor" } })
        .eq("id", escalationModel.id);
    }
  });

  it("cannot insert model versions (owner-only table policy)", async () => {
    const editorClient = makeClient(TEST_ANON_KEY);
    await signInClient(editorClient, editor);
    try {
      const inserted = await editorClient.from("model_versions").insert({
        model_id: escalationModel.id,
        version: 99,
        model_json: {},
        created_by: editor.id,
      }).select("id");
      expect(inserted.error).toBeTruthy();
      expect(inserted.data || []).toHaveLength(0);
    } finally {
      await service.from("model_versions").delete().eq("model_id", escalationModel.id).eq("version", 99);
    }
  });
});
