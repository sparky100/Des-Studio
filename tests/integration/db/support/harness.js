// Shared helpers for tests/integration/db/**. These tests run against a real
// local Supabase stack (Postgres + GoTrue + PostgREST), never mocks.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export const TEST_URL = process.env.TEST_SUPABASE_URL;
export const TEST_ANON_KEY = process.env.TEST_SUPABASE_ANON_KEY;
export const TEST_SERVICE_ROLE_KEY = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
export const TEST_PASSWORD = "Flow-integration-password-123!";

export function makeClient(key) {
  return createClient(TEST_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function serviceClient() {
  return makeClient(TEST_SERVICE_ROLE_KEY);
}

export function anonClient() {
  return makeClient(TEST_ANON_KEY);
}

export async function signInClient(client, account) {
  const { error } = await client.auth.signInWithPassword({
    email: account.email,
    password: account.password,
  });
  if (error) throw new Error(`sign-in failed for ${account.email}: ${error.message}`);
  return client;
}

export async function signIn(account) {
  return signInClient(makeClient(TEST_ANON_KEY), account);
}

export async function createAccount(service, prefix, fullName) {
  const email = `${prefix}-${randomUUID()}@flow-integration.test`;
  const { data, error } = await service.auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (error) throw new Error(`createUser ${prefix} failed: ${error.message}`);
  return { id: data.user.id, email, password: TEST_PASSWORD, fullName };
}

export async function createSignedInAccount(service, prefix, fullName) {
  const account = await createAccount(service, prefix, fullName);
  const client = await signIn(account);
  return { ...account, client };
}

export async function promoteToAdmin(service, userId) {
  const { error } = await service.rpc("test_set_profile_role", { p_user_id: userId, p_role: "admin" });
  if (error) throw new Error(`promoteToAdmin failed: ${error.message}`);
}

/** Delete test users and the rows keyed to them that do not cascade. */
export async function cleanupAccounts(service, accounts) {
  const ids = accounts.map(account => account.id).filter(Boolean);
  if (!ids.length) return;
  await service.from("share_links").delete().in("created_by", ids);
  await service.from("studies").delete().in("run_by", ids);
  for (const id of ids) {
    // Cascades profiles, des_models, simulation_runs, experiments, scenarios,
    // user_settings, model_versions, model_schedules and study_points.
    await service.auth.admin.deleteUser(id).catch(() => {});
  }
}

/** Minimal valid engineering model for persistence tests. */
export function sampleModel(name = "Integration model") {
  return {
    name,
    description: "Sprint 100 DB integration fixture",
    entityTypes: [
      { id: "et_job", name: "Job", role: "customer", count: 0, attrDefs: [] },
      { id: "et_machine", name: "Machine", role: "server", count: 1, attrDefs: [] },
    ],
    queues: [
      { id: "q_jobs", name: "Jobs", customerType: "Job", discipline: "FIFO", capacity: "" },
    ],
    stateVariables: [],
    bEvents: [
      {
        id: "b_arrive", name: "Arrive", scheduledTime: "0", effect: "ARRIVE(Job, Jobs)",
        schedules: [{ eventId: "b_arrive", dist: "Exponential", distParams: { mean: "2" } }],
      },
      { id: "b_done", name: "Done", scheduledTime: "9999", effect: "COMPLETE()", schedules: [] },
    ],
    cEvents: [
      {
        id: "c_serve", name: "Serve", priority: 1,
        condition: "queue(Jobs).length > 0 AND idle(Machine).count > 0",
        effect: "ASSIGN(Jobs, Machine)",
        cSchedules: [{ eventId: "b_done", dist: "Fixed", distParams: { value: "1" }, useEntityCtx: true }],
      },
    ],
    visibility: "private",
    access: {},
    tags: [],
    evidence: [
      { id: "ev_mean", name: "Arrival evidence", type: "data", description: "Observed inter-arrivals" },
    ],
    assumptions: [
      { id: "as_fifo", name: "FIFO order", text: "Jobs are served first in, first out." },
    ],
    backingLinks: [
      { id: "bl_1", recordType: "evidence", recordId: "ev_mean", targetType: "b_event", targetId: "b_arrive" },
    ],
  };
}

/** A small valid summary/result object accepted by saveSimulationRun. */
export function sampleRunResult() {
  return {
    summary: { total: 4, served: 3, reneged: 1, balked: 0, avgWait: 1.25, avgSvc: 2.5, avgSojourn: 3.75 },
    finalTime: 20,
    timeSeries: [{ t: 0, byQueue: { Jobs: 0 }, byServer: { Machine: 0 } }],
    perQueue: { Jobs: { balkCount: 0, blockingCount: 0 } },
    goalOutcomes: [],
    _experiment_config: { seed: 7, replications: 1, maxSimTime: 20, warmupPeriod: 0 },
  };
}

/** Column-safe PostgREST error text assertion helper. */
export function errorCode(result) {
  return result?.error?.code || null;
}
