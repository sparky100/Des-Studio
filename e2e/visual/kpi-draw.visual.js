// Opt-in thresholded visual snapshots for stable surfaces only:
// - Draw canvas at desktop-1440 (no animation, free of live data)
// - Results KPI cards from a fixed-seed single run
// Run with `npm run test:e2e:visual`; refresh baselines with
// `npm run test:e2e:visual:update`. Not part of the required E2E suite.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  goToSection,
  makeAccount,
  openTemplate,
  signIn,
  waitForLatestRun,
} from "../support/app.js";

test.describe("Optional visual snapshots", () => {
  let service;
  let account;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-visual", "Visual Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("Draw canvas baseline at 1440", async ({ page }) => {
    await signIn(page, account);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: "Design", exact: true }).click();
    await page.getByRole("button", { name: "Draw", exact: true }).click();
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    await page.evaluate(() => document.fonts?.ready);
    await expect(page.locator(".react-flow").first()).toHaveScreenshot("draw-canvas.png");
  });

  test("Results KPI cards baseline with fixed seed", async ({ page }) => {
    await signIn(page, account);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const { data: models, error } = await service
      .from("des_models").select("id").eq("owner_id", account.id)
      .order("created_at", { ascending: false }).limit(1);
    expect(error).toBeNull();
    const modelId = models[0].id;
    const before = await waitForLatestRun(service, modelId);
    const initialCount = before.length;

    await goToSection(page, "Run");
    await page.getByRole("button", { name: /setup/i }).click();
    await page.getByLabel("Warm-up period").fill("0");
    await page.getByLabel("Replication count").fill("1");
    await page.getByLabel("Simulation seed").fill("42");
    await page.getByLabel("Run duration").fill("500");
    await page.getByRole("button", { name: /setup/i }).first().click();
    await page.getByRole("button", { name: /batch run/i }).click();
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await waitForLatestRun(service, modelId)).length, { timeout: 30_000 })
      .toBeGreaterThan(initialCount);

    await goToSection(page, "Results");
    await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
    await page.evaluate(() => document.fonts?.ready);
    const summarySection = page.getByText("RESULTS SUMMARY").first().locator("xpath=../..");
    await expect(summarySection).toHaveScreenshot("results-kpi-cards.png");
  });
});
