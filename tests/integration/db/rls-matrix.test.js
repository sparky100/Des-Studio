// RLS / privacy matrix against real local Supabase (Postgres + GoTrue + PostgREST).
// Covers owner, non-owner, editor collaborator, viewer collaborator, platform
// admin and anonymous callers across the tables and RPCs touched by #620.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  cleanupAccounts,
  createSignedInAccount,
  errorCode,
  promoteToAdmin,
  serviceClient,
} from "./support/harness.js";

const service = serviceClient();
const anon = anonClient();
let owner, other, editor, viewer, admin;

let ownerModel, publicModel, privateOtherModel;
let ownerRun, publicRun;
let ownerSchedule, publicSchedule;
let ownerSettings, ownerExperiment, ownerStudy, ownerScenario, ownerDiagnosis, ownerShareLink;
let publishedDraft;

async function insertRow(client, table, row, columns = "*") {
  const { data, error } = await client.from(table).insert(row).select(columns).single();
  if (error) throw new Error(`seed insert ${table}: ${error.message}`);
  return data;
}

function idsOf(result) {
  expect(result.error, result.error?.message).toBeNull();
  return (result.data || []).map(row => row.id);
}

beforeAll(async () => {
  owner = await createSignedInAccount(service, "rls-owner", "RLS Owner");
  other = await createSignedInAccount(service, "rls-other", "RLS Other");
  editor = await createSignedInAccount(service, "rls-editor", "RLS Editor");
  viewer = await createSignedInAccount(service, "rls-viewer", "RLS Viewer");
  admin = await createSignedInAccount(service, "rls-admin", "RLS Admin");
  await promoteToAdmin(service, admin.id);

  ownerModel = await insertRow(owner.client, "des_models", {
    owner_id: owner.id,
    name: `RLS owner model ${owner.id.slice(0, 8)}`,
    visibility: "private",
    access: { [editor.id]: "editor", [viewer.id]: "viewer" },
    tags: ["rls"],
    model_json: { schemaVersion: 1, entityTypes: [], queues: [], bEvents: [], cEvents: [] },
  }, "id, name, owner_id, visibility, access");

  publicModel = await insertRow(other.client, "des_models", {
    owner_id: other.id,
    name: `RLS public model ${other.id.slice(0, 8)}`,
    visibility: "public",
    access: {},
    model_json: {},
  }, "id, name");

  privateOtherModel = await insertRow(other.client, "des_models", {
    owner_id: other.id,
    name: `RLS private other ${other.id.slice(0, 8)}`,
    visibility: "private",
    access: {},
    model_json: {},
  }, "id, name");

  ownerRun = await insertRow(owner.client, "simulation_runs", {
    model_id: ownerModel.id,
    run_by: owner.id,
    replications: 1,
    max_simulation_time: 20,
    seed: 7,
    run_label: "RLS owner run",
    results_json: { summary: { total: 1, served: 1 } },
  }, "id, run_by, model_id");

  publicRun = await insertRow(other.client, "simulation_runs", {
    model_id: publicModel.id,
    run_by: other.id,
    replications: 1,
    max_simulation_time: 20,
    seed: 8,
    run_label: "RLS public run",
    results_json: { summary: { total: 1, served: 1 } },
  }, "id");

  ownerSchedule = await insertRow(owner.client, "model_schedules", {
    model_id: ownerModel.id,
    name: "Owner timetable",
    schedule_json: [{ eventId: "b1", rows: [{ time: 10 }] }],
    is_default: true,
    created_by: owner.id,
  }, "id, name");

  publicSchedule = await insertRow(other.client, "model_schedules", {
    model_id: publicModel.id,
    name: "Public timetable",
    schedule_json: [{ eventId: "b2", rows: [{ time: 20 }] }],
    created_by: other.id,
  }, "id, name");

  ownerSettings = await insertRow(owner.client, "user_settings", {
    user_id: owner.id,
    schema_version: 1,
    settings_json: { theme: "dark" },
  }, "user_id");

  ownerExperiment = await insertRow(owner.client, "experiments", {
    model_id: ownerModel.id,
    user_id: owner.id,
    name: "Owner experiment",
    config: { seed: 1 },
  }, "id");

  ownerStudy = await insertRow(owner.client, "studies", {
    model_id: ownerModel.id,
    run_by: owner.id,
    definition: { name: "Owner study", planType: "grid1d" },
    schema_version: 1,
    status: "complete",
    origin: { kind: "user" },
  }, "id");
  await owner.client.from("study_points").insert({
    study_id: ownerStudy.id,
    point_index: 0,
    params: { x: 1 },
    replications: 1,
    metrics: { avgWait: 1 },
  });

  ownerScenario = await insertRow(owner.client, "scenarios", {
    model_id: ownerModel.id,
    created_by: owner.id,
    name: "Owner scenario",
    param_deltas: [],
    replications: 1,
  }, "id");

  ownerDiagnosis = await insertRow(owner.client, "diagnoses", {
    run_id: ownerRun.id,
    user_id: owner.id,
    result: { findings: [] },
  }, "id");

  ownerShareLink = await insertRow(owner.client, "share_links", {
    run_id: ownerRun.id,
    created_by: owner.id,
    token: `rls-token-${owner.id}`,
    config: { title: "RLS share" },
  }, "id, token");

  // Owner creating their own draft published row (publishing itself is covered
  // by publish-rpcs.test.js).
  publishedDraft = await insertRow(owner.client, "published_models", {
    model_id: ownerModel.id,
    owner_id: owner.id,
    title: "RLS draft title",
  }, "id, status, owner_id");
}, 60000);

afterAll(async () => {
  await service.from("published_models").delete().in("model_id", [ownerModel?.id, publicModel?.id, privateOtherModel?.id].filter(Boolean));
  await cleanupAccounts(service, [owner, other, editor, viewer, admin].filter(Boolean));
});

describe("RLS matrix — profiles & profile cards", () => {
  it("profiles: users see only their own row; admins see all; anon sees none", async () => {
    const otherRows = await other.client.from("profiles").select("id, email, role");
    expect(idsOf(otherRows)).toEqual([other.id]);

    const ownerRows = await owner.client.from("profiles").select("id");
    expect(idsOf(ownerRows)).toEqual([owner.id]);

    const adminRows = await admin.client.from("profiles").select("id").in("id", [owner.id, other.id, editor.id, viewer.id, admin.id]);
    expect(new Set(idsOf(adminRows))).toEqual(new Set([owner.id, other.id, editor.id, viewer.id, admin.id]));

    const anonRows = await anon.from("profiles").select("id");
    expect(idsOf(anonRows)).toEqual([]);
  });

  it("profiles: non-admins cannot change privileged columns (role/suspended); admins can", async () => {
    const escalate = await other.client
      .from("profiles")
      .update({ role: "admin" })
      .eq("id", other.id)
      .select("id");
    expect(escalate.error).toBeTruthy();

    const crossUpdate = await other.client
      .from("profiles")
      .update({ full_name: "Hijacked" })
      .eq("id", owner.id)
      .select("id");
    expect(idsOf(crossUpdate)).toEqual([]);

    const adminUpdate = await admin.client
      .from("profiles")
      .update({ plan: "pro" })
      .eq("id", other.id)
      .select("id, plan");
    expect(adminUpdate.error).toBeNull();
    expect(adminUpdate.data?.[0]?.plan).toBe("pro");
  });

  it("profiles: users can update their own harmless fields", async () => {
    const result = await other.client
      .from("profiles")
      .update({ full_name: "Other Renamed" })
      .eq("id", other.id)
      .select("id, full_name");
    expect(result.error).toBeNull();
    expect(result.data?.[0]?.full_name).toBe("Other Renamed");
  });

  it("get_profile_cards: gated email, directory fields only, and null for unshared people", async () => {
    const ownerCards = await owner.client.rpc("get_profile_cards", {
      p_ids: [owner.id, other.id, editor.id, viewer.id, admin.id],
    });
    expect(ownerCards.error).toBeNull();
    const byId = Object.fromEntries((ownerCards.data || []).map(card => [card.id, card]));

    expect(byId[owner.id].email).toBe(owner.email); // self
    expect(byId[editor.id].email).toBe(editor.email); // Flow collaborator
    expect(byId[viewer.id].email).toBe(viewer.email); // Flow collaborator
    expect(byId[other.id].email).toBeNull(); // unshared
    expect(byId[admin.id].email).toBeNull(); // not a Flow share

    for (const card of Object.values(byId)) {
      expect(card).not.toHaveProperty("role");
      expect(card).not.toHaveProperty("plan");
      expect(card).not.toHaveProperty("suspended");
      expect(card).not.toHaveProperty("last_active_at");
    }

    const otherCards = await other.client.rpc("get_profile_cards", {
      p_ids: [owner.id, other.id, editor.id],
    });
    const otherById = Object.fromEntries((otherCards.data || []).map(card => [card.id, card]));
    expect(otherById[other.id].email).toBe(other.email);
    expect(otherById[owner.id].email).toBeNull();
    expect(otherById[editor.id].email).toBeNull();

    const anonCards = await anon.rpc("get_profile_cards", { p_ids: [owner.id] });
    expect(anonCards.error).toBeTruthy();
  });

  it("find_profile_id_by_email: exact, case-insensitive, authenticated only", async () => {
    const exact = await other.client.rpc("find_profile_id_by_email", { p_email: owner.email.toUpperCase() });
    expect(exact.error).toBeNull();
    expect(exact.data).toBe(owner.id);

    const partial = await other.client.rpc("find_profile_id_by_email", { p_email: owner.email.slice(0, 8) });
    expect(partial.error).toBeNull();
    expect(partial.data).toBeNull();

    const anonCall = await anon.rpc("find_profile_id_by_email", { p_email: owner.email });
    expect(anonCall.error).toBeTruthy();
  });
});

describe("RLS matrix — des_models", () => {
  it("select: owner/editor/viewer access, public visibility, and no cross-user private leakage", async () => {
    const ownerIds = idsOf(await owner.client.from("des_models").select("id"));
    expect(ownerIds).toContain(ownerModel.id);
    expect(ownerIds).toContain(publicModel.id); // public models are visible to signed-in users
    expect(ownerIds).not.toContain(privateOtherModel.id);

    const otherIds = idsOf(await other.client.from("des_models").select("id"));
    expect(otherIds).not.toContain(ownerModel.id); // private + not shared with other
    expect(otherIds).toContain(publicModel.id);
    expect(otherIds).toContain(privateOtherModel.id);

    const editorIds = idsOf(await editor.client.from("des_models").select("id"));
    expect(editorIds).toContain(ownerModel.id);
    const viewerIds = idsOf(await viewer.client.from("des_models").select("id"));
    expect(viewerIds).toContain(ownerModel.id);
    const adminIds = idsOf(await admin.client.from("des_models").select("id"));
    expect(adminIds).not.toContain(ownerModel.id); // platform admin is not an implicit model collaborator

    const anonRows = await anon.from("des_models").select("id");
    expect(idsOf(anonRows)).toEqual([]);
  });

  it("write: other and viewer cannot update; editor can update; non-owners cannot delete; owner_id cannot be spoofed", async () => {
    const otherUpdate = await other.client.from("des_models").update({ name: "Hijacked" }).eq("id", ownerModel.id).select("id");
    expect(idsOf(otherUpdate)).toEqual([]);

    const viewerUpdate = await viewer.client.from("des_models").update({ name: "Viewer edit" }).eq("id", ownerModel.id).select("id");
    expect(idsOf(viewerUpdate)).toEqual([]);

    const editorUpdate = await editor.client.from("des_models").update({ description: "Editor edit" }).eq("id", ownerModel.id).select("id, description");
    expect(editorUpdate.error).toBeNull();
    expect(editorUpdate.data?.[0]?.id).toBe(ownerModel.id);

    const editorDelete = await editor.client.from("des_models").delete().eq("id", ownerModel.id).select("id");
    expect(idsOf(editorDelete)).toEqual([]);

    const spoofInsert = await other.client.from("des_models").insert({ owner_id: owner.id, name: "Spoofed" }).select("id");
    expect(spoofInsert.error).toBeTruthy();

    const stillThere = await owner.client.from("des_models").select("id, name").eq("id", ownerModel.id).single();
    expect(stillThere.error).toBeNull();
    expect(stillThere.data.name).not.toBe("Hijacked");
  });
});

describe("RLS matrix — simulation_runs", () => {
  it("select: own runs and runs of accessible models only; public runs for signed-in users; none for anon", async () => {
    expect(idsOf(await owner.client.from("simulation_runs").select("id"))).toEqual(expect.arrayContaining([ownerRun.id, publicRun.id]));
    expect(idsOf(await other.client.from("simulation_runs").select("id"))).not.toContain(ownerRun.id);
    expect(idsOf(await editor.client.from("simulation_runs").select("id"))).toContain(ownerRun.id);
    expect(idsOf(await viewer.client.from("simulation_runs").select("id"))).toContain(ownerRun.id);
    expect(idsOf(await admin.client.from("simulation_runs").select("id"))).not.toContain(ownerRun.id);
    expect(idsOf(await anon.from("simulation_runs").select("id"))).toEqual([]);
  });

  it("write: only run_by can update/delete; other users get zero rows; insert requires matching run_by", async () => {
    const otherUpdate = await other.client.from("simulation_runs").update({ run_label: "Hijacked" }).eq("id", ownerRun.id).select("id");
    expect(idsOf(otherUpdate)).toEqual([]);

    const editorUpdate = await editor.client.from("simulation_runs").update({ run_label: "Editor change" }).eq("id", ownerRun.id).select("id");
    expect(idsOf(editorUpdate)).toEqual([]);

    const ownerUpdate = await owner.client.from("simulation_runs").update({ run_label: "Owner renamed" }).eq("id", ownerRun.id).select("id, run_label");
    expect(ownerUpdate.error).toBeNull();
    expect(ownerUpdate.data?.[0]?.run_label).toBe("Owner renamed");

    const otherDelete = await other.client.from("simulation_runs").delete().eq("id", ownerRun.id).select("id");
    expect(idsOf(otherDelete)).toEqual([]);

    const spoofInsert = await other.client.from("simulation_runs").insert({
      model_id: ownerModel.id,
      run_by: owner.id,
      replications: 1,
      max_simulation_time: 10,
      results_json: {},
    }).select("id");
    expect(spoofInsert.error).toBeTruthy();
  });
});

describe("RLS matrix — model_schedules", () => {
  it("select: owner and granted collaborators; public schedules readable; others and anon cannot see private schedules", async () => {
    expect(idsOf(await owner.client.from("model_schedules").select("id"))).toContain(ownerSchedule.id);
    expect(idsOf(await editor.client.from("model_schedules").select("id"))).toContain(ownerSchedule.id);
    expect(idsOf(await viewer.client.from("model_schedules").select("id"))).toContain(ownerSchedule.id);
    expect(idsOf(await other.client.from("model_schedules").select("id"))).not.toContain(ownerSchedule.id);
    expect(idsOf(await admin.client.from("model_schedules").select("id"))).not.toContain(ownerSchedule.id);
    expect(idsOf(await anon.from("model_schedules").select("id"))).not.toContain(ownerSchedule.id);

    // A signed-in non-owner can read a public model's schedule (the policy's
    // subquery on des_models is still subject to that table's RLS, so this is
    // effectively an authenticated-only read, not anonymous).
    const publicRows = await admin.client.from("model_schedules").select("id").eq("model_id", publicModel.id);
    expect(idsOf(publicRows)).toContain(publicSchedule.id);
    const anonPublicRows = await anon.from("model_schedules").select("id").eq("model_id", publicModel.id);
    expect(idsOf(anonPublicRows)).toEqual([]);
  });

  it("write: owner and editor can manage schedules; viewer, other and anon cannot", async () => {
    const viewerUpdate = await viewer.client.from("model_schedules").update({ name: "Viewer edit" }).eq("id", ownerSchedule.id).select("id");
    expect(idsOf(viewerUpdate)).toEqual([]);

    const viewerInsert = await viewer.client.from("model_schedules").insert({
      model_id: ownerModel.id, name: "Viewer schedule", schedule_json: [], created_by: viewer.id,
    }).select("id");
    expect(viewerInsert.error).toBeTruthy();

    const otherDelete = await other.client.from("model_schedules").delete().eq("id", ownerSchedule.id).select("id");
    expect(idsOf(otherDelete)).toEqual([]);

    const editorInsert = await editor.client.from("model_schedules").insert({
      model_id: ownerModel.id, name: "Editor schedule", schedule_json: [], created_by: editor.id,
    }).select("id, name").single();
    expect(editorInsert.error).toBeNull();
    expect(editorInsert.data.id).toBeTruthy();

    const editorUpdate = await editor.client.from("model_schedules").update({ name: "Editor schedule renamed" }).eq("id", editorInsert.data.id).select("id, name");
    expect(editorUpdate.error).toBeNull();
    expect(editorUpdate.data?.[0]?.name).toBe("Editor schedule renamed");

    const editorDelete = await editor.client.from("model_schedules").delete().eq("id", editorInsert.data.id).select("id");
    expect(editorDelete.error).toBeNull();
    expect(editorDelete.data?.length).toBe(1);
  });
});

describe("RLS matrix — studies, experiments, scenarios, diagnoses, user_settings", () => {
  it("studies & study_points: only the owner (run_by) can read or write", async () => {
    expect(idsOf(await owner.client.from("studies").select("id"))).toContain(ownerStudy.id);
    expect(idsOf(await other.client.from("studies").select("id"))).not.toContain(ownerStudy.id);
    expect(idsOf(await editor.client.from("studies").select("id"))).not.toContain(ownerStudy.id);

    const ownerPoints = await owner.client.from("study_points").select("id").eq("study_id", ownerStudy.id);
    expect(idsOf(ownerPoints).length).toBe(1);
    const otherPoints = await other.client.from("study_points").select("id").eq("study_id", ownerStudy.id);
    expect(idsOf(otherPoints)).toEqual([]);

    const otherInsert = await other.client.from("studies").insert({
      model_id: ownerModel.id, run_by: owner.id, definition: { name: "Spoof" }, schema_version: 1, status: "complete",
    }).select("id");
    expect(otherInsert.error).toBeTruthy();

    const otherDelete = await other.client.from("studies").delete().eq("id", ownerStudy.id).select("id");
    expect(idsOf(otherDelete)).toEqual([]);
  });

  it("experiments: only the owning user can read, update, or delete", async () => {
    expect(idsOf(await owner.client.from("experiments").select("id"))).toContain(ownerExperiment.id);
    expect(idsOf(await other.client.from("experiments").select("id"))).not.toContain(ownerExperiment.id);
    expect(idsOf(await admin.client.from("experiments").select("id"))).not.toContain(ownerExperiment.id);

    const otherUpdate = await other.client.from("experiments").update({ name: "Hijacked" }).eq("id", ownerExperiment.id).select("id");
    expect(idsOf(otherUpdate)).toEqual([]);
    const otherDelete = await other.client.from("experiments").delete().eq("id", ownerExperiment.id).select("id");
    expect(idsOf(otherDelete)).toEqual([]);
  });

  it("scenarios: only the creator can read or manage", async () => {
    expect(idsOf(await owner.client.from("scenarios").select("id"))).toContain(ownerScenario.id);
    expect(idsOf(await other.client.from("scenarios").select("id"))).not.toContain(ownerScenario.id);
    const otherDelete = await other.client.from("scenarios").delete().eq("id", ownerScenario.id).select("id");
    expect(idsOf(otherDelete)).toEqual([]);
  });

  it("diagnoses: ownership follows the parent simulation_run's run_by", async () => {
    expect(idsOf(await owner.client.from("diagnoses").select("id"))).toContain(ownerDiagnosis.id);
    expect(idsOf(await other.client.from("diagnoses").select("id"))).not.toContain(ownerDiagnosis.id);
    expect(idsOf(await editor.client.from("diagnoses").select("id"))).not.toContain(ownerDiagnosis.id);
  });

  it("user_settings: only the owning user can read or update", async () => {
    const ownerSettingsRows = await owner.client.from("user_settings").select("user_id");
    expect(ownerSettingsRows.error).toBeNull();
    expect(ownerSettingsRows.data.map(row => row.user_id)).toEqual([owner.id]);

    const otherSettingsRows = await other.client.from("user_settings").select("user_id");
    expect(otherSettingsRows.error).toBeNull();
    expect(otherSettingsRows.data).toEqual([]);

    const otherUpdate = await other.client.from("user_settings").update({ settings_json: { theme: "light" } }).eq("user_id", owner.id).select("user_id");
    expect(idsOf(otherUpdate)).toEqual([]);
  });
});

describe("RLS matrix — share_links & shared dashboard RPC", () => {
  it("share_links: only the creator can list rows; anon/other cannot enumerate tokens", async () => {
    expect(idsOf(await owner.client.from("share_links").select("id"))).toContain(ownerShareLink.id);
    expect(idsOf(await other.client.from("share_links").select("id"))).toEqual([]);
    expect(idsOf(await admin.client.from("share_links").select("id"))).toEqual([]);
    expect(idsOf(await anon.from("share_links").select("id"))).toEqual([]);
  });

  it("get_shared_dashboard: token holders get the dashboard; revoked links report revoked", async () => {
    const ok = await anon.rpc("get_shared_dashboard", { p_token: ownerShareLink.token });
    expect(ok.error).toBeNull();
    expect(ok.data.status).toBe("ok");
    expect(ok.data.run.id).toBe(ownerRun.id);
    expect(ok.data.model.name).toBe(ownerModel.name);

    const otherRevoke = await other.client.from("share_links").update({ revoked_at: new Date().toISOString() }).eq("id", ownerShareLink.id).select("id");
    expect(idsOf(otherRevoke)).toEqual([]);

    const ownerRevoke = await owner.client.from("share_links").update({ revoked_at: new Date().toISOString() }).eq("id", ownerShareLink.id).select("id, revoked_at");
    expect(ownerRevoke.error).toBeNull();
    expect(ownerRevoke.data?.[0]?.revoked_at).toBeTruthy();

    const revoked = await anon.rpc("get_shared_dashboard", { p_token: ownerShareLink.token });
    expect(revoked.error).toBeNull();
    expect(revoked.data.status).toBe("revoked");
  });
});

describe("RLS matrix — published_models direct table access", () => {
  it("owner sees own draft row; other users, admins and anon cannot read it directly", async () => {
    expect(publishedDraft.status).toBe("draft");
    expect(idsOf(await owner.client.from("published_models").select("id"))).toContain(publishedDraft.id);
    expect(idsOf(await other.client.from("published_models").select("id"))).not.toContain(publishedDraft.id);
    expect(idsOf(await editor.client.from("published_models").select("id"))).not.toContain(publishedDraft.id);
    expect(idsOf(await admin.client.from("published_models").select("id"))).not.toContain(publishedDraft.id);
    expect(idsOf(await anon.from("published_models").select("id"))).toEqual([]);
  });
});
