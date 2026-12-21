// E2E-GOLDEN-RUN: template → auto batch run → Results match the saved engine
// run → full page reload → history/results are still there.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  goToSection,
  makeAccount,
  openSavedModel,
  openTemplate,
  readResultsSummary,
  signIn,
  waitForLatestRun,
} from "./support/app.js";

test.describe("Golden run", () => {
  let service;
  let account;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-golden", "Golden Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("template → Run → Results match the saved engine run, and survive reload", async ({ page }) => {
    await signIn(page, account);

    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const { data: models, error: modelError } = await service
      .from("des_models").select("id, name").eq("owner_id", account.id);
    expect(modelError).toBeNull();
    const model = models.find(m => m.name === "M/M/1 Queue");
    expect(model, "template saves a private model for the user").toBeTruthy();

    const runs = await waitForLatestRun(service, model.id);
    const run = runs[0];
    const summary = run.results_json?.summary;
    expect(summary, "saved run carries engine summary").toBeTruthy();
    expect(summary.served).toBeGreaterThan(0);

    await goToSection(page, "Results");
    await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
    const displayed = await readResultsSummary(page);
    expect(displayed.served).toBe(summary.served);
    expect(displayed.avgWait).toBeCloseTo(Number(summary.avgWait.toFixed(1)), 5);

    // Full browser reload: session and saved run/results persist from Postgres.
    await page.reload();
    await page.getByRole("heading", { name: "Model Library" }).waitFor({ timeout: 20_000 });
    await openSavedModel(page, "M/M/1 Queue");

    await goToSection(page, "Results");
    await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
    const afterReload = await readResultsSummary(page);
    expect(afterReload.served).toBe(summary.served);
    expect(afterReload.avgWait).toBeCloseTo(Number(summary.avgWait.toFixed(1)), 5);
  });
});
