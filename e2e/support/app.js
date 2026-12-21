// Shared Playwright helpers for e2e/**. Uses real local Supabase Auth/DB via
// the integration harness (tests/integration/db/support/harness.js).
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cleanupAccounts,
  createAccount,
  serviceClient,
} from "../../tests/integration/db/support/harness.js";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function getService() {
  return serviceClient();
}

export async function makeAccount(service, prefix, fullName) {
  return createAccount(service, prefix, fullName);
}

export async function cleanup(service, accounts) {
  for (const account of accounts.filter(Boolean)) {
    // Share links have no FK cascade; remove by creator before deleting the user.
  }
  await cleanupAccounts(service, accounts.filter(Boolean));
}

/** Sign in through the real auth UI and dismiss the first-run welcome dialog. */
export async function signIn(page, account) {
  await page.goto("/");
  await page.getByRole("button", { name: /sign in \/ sign up/i }).click();
  await page.getByPlaceholder("Email").fill(account.email);
  await page.getByPlaceholder("Password").fill(account.password);
  await page.getByRole("button", { name: "Sign In", exact: true }).last().click();
  await page.getByRole("heading", { name: "Model Library" }).waitFor({ timeout: 20_000 });
  await dismissWelcome(page);
}

export async function dismissWelcome(page) {
  const skip = page.getByRole("button", { name: /skip for now/i });
  try {
    await skip.waitFor({ state: "visible", timeout: 2500 });
    await skip.click();
  } catch {
    // Dialog already dismissed or not shown.
  }
}

export async function openTemplate(page, templateName) {
  await page.getByRole("tab", { name: /templates/i }).click();
  await page.getByText(templateName, { exact: true }).first().click();
  await page.getByRole("button", { name: "Design", exact: true }).waitFor({ timeout: 20_000 });
}

export async function importExample(page, relativeFile) {
  await page.getByRole("button", { name: /\+ new model/i }).click();
  const dialog = page.getByRole("dialog", { name: "New Model" });
  await dialog.waitFor();
  await dialog.locator('input[type="file"]').setInputFiles(path.join(REPO_ROOT, relativeFile));
  // Import lands on the new model's detail view.
  await page.getByRole("button", { name: "Design", exact: true }).waitFor({ timeout: 20_000 });
}

export async function openSavedModel(page, name) {
  await dismissWelcome(page);
  await page.getByText(name, { exact: true }).first().click();
  await page.getByRole("button", { name: "Design", exact: true }).waitFor({ timeout: 20_000 });
}

export async function goToSection(page, name) {
  await page.getByRole("button", { name, exact: true }).first().click();
}

export async function clickDesignSubTab(page, name) {
  await page.getByRole("button", { name, exact: true }).first().click();
}

export async function waitForLatestRun(service, modelId, minRuns = 1) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const { data, error } = await service
      .from("simulation_runs")
      .select("id, run_label, total_served, total_arrived, avg_wait_time, results_json, seed, replications, max_simulation_time, warmup_period, ran_at")
      .eq("model_id", modelId)
      .order("ran_at", { ascending: false });
    if (error) throw new Error(error.message);
    if ((data || []).length >= minRuns) return data;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${minRuns} saved run(s) on model ${modelId}`);
}

/** Read the visible Results workspace values (AVG WAIT / SERVED etc.). */
export async function readResultsSummary(page) {
  const body = await page.locator("body").innerText();
  const waitMatch = body.match(/AVG WAIT\s+([\d.]+)/);
  const servedMatch = body.match(/SERVED\s+(\d+)/);
  return {
    avgWait: waitMatch ? Number(waitMatch[1]) : null,
    served: servedMatch ? Number(servedMatch[1]) : null,
    body,
  };
}
