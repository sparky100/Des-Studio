// E2E-RESPONSIVE: Explore dialog two-pane threshold (>=1100px) and stacked
// below it; ModelDetail / Run / Results have no horizontal overflow at
// 1280 / 768 / 375 widths.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  goToSection,
  makeAccount,
  openSavedModel,
  openTemplate,
  signIn,
} from "./support/app.js";

async function hasHorizontalOverflow(page) {
  return page.evaluate(() => ({
    viewport: window.innerWidth,
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
}

async function latestModel(service, userId) {
  const { data, error } = await service
    .from("des_models").select("id, model_json").eq("owner_id", userId)
    .order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return data[0];
}

test.describe("Responsive layouts", () => {
  let service;
  let exploreAccount;
  let screenAccount;

  test.beforeAll(async () => {
    service = getService();
    exploreAccount = await makeAccount(service, "e2e-explore-layout", "Explore Layout");
    screenAccount = await makeAccount(service, "e2e-screen-layout", "Screen Layout");
  });

  test.afterAll(async () => {
    await cleanup(service, [exploreAccount, screenAccount]);
  });

  test("Explore results workspace is two-pane at 1440 and stacked at 1024 and 768", async ({ page }) => {
    // Stub the LLM proxy so the analysis ends predictably in the done phase.
    await page.route("**/functions/v1/llm-proxy**", route =>
      route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "E2E LLM stub" }) })
    );

    await signIn(page, exploreAccount);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    // Shorten the horizon used by Explore (it reads model.experimentDefaults).
    const model = await latestModel(service, exploreAccount.id);
    const updated = {
      ...model.model_json,
      experimentDefaults: {
        ...(model.model_json.experimentDefaults || {}),
        replications: 1,
        seed: 42,
        warmupPeriod: 0,
        maxSimTime: 10,
        terminationMode: "time",
      },
    };
    const { error: updateError } = await service.from("des_models").update({ model_json: updated }).eq("id", model.id);
    expect(updateError).toBeNull();

    await page.reload();
    await page.getByRole("heading", { name: "Model Library" }).waitFor({ timeout: 20_000 });
    await openSavedModel(page, "M/M/1 Queue");

    await page.getByRole("button", { name: /simulation assistant/i }).click();
    await page.getByRole("button", { name: /optimise/i }).first().click();
    const dialog = page.getByRole("dialog", { name: "Explore panel" });
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: /^proceed( anyway)?$/i }).click();

    // Handle the adaptive checkpoint whenever it appears (it can take a few
    // seconds for the 100-reparation checkpoint to show up on a loaded machine).
    const checkpointStop = page.getByRole("button", { name: /stop here/i });
    const resultsHeading = page.getByText("RESULTS SUMMARY").first();
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline && !(await resultsHeading.isVisible().catch(() => false))) {
      if (await checkpointStop.isVisible().catch(() => false)) {
        await checkpointStop.click().catch(() => {});
      }
      await page.waitForTimeout(150);
    }
    await expect(resultsHeading).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole("button", { name: /^Analysis$/ })).toBeVisible();

    // 1440: wide two-pane with named regions, side-by-side.
    await page.setViewportSize({ width: 1440, height: 900 });
    const runSummaryRegion = page.getByRole("region", { name: "Run summary" });
    const analysisRegion = page.getByRole("region", { name: "AI analysis" });
    await expect(runSummaryRegion).toBeVisible();
    await expect(analysisRegion).toBeVisible();
    const leftBox = await runSummaryRegion.boundingBox();
    const rightBox = await analysisRegion.boundingBox();
    expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(rightBox.x + 2);
    const dialogBox1440 = await dialog.boundingBox();
    expect(dialogBox1440.width).toBeLessThanOrEqual(1440);
    const overflow1440 = await hasHorizontalOverflow(page);
    expect(overflow1440.doc).toBeLessThanOrEqual(overflow1440.viewport + 1);

    // 1024 and 768: below the two-pane threshold, stacked, no named regions.
    for (const size of [{ width: 1024, height: 768 }, { width: 768, height: 1024 }]) {
      await page.setViewportSize(size);
      await expect(page.getByRole("region", { name: "Run summary" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "AI analysis" })).toHaveCount(0);
      const summaryBox = await resultsHeading.boundingBox();
      const analysisBox = await page.getByRole("button", { name: /^Analysis$/ }).boundingBox();
      expect(summaryBox.y).toBeLessThan(analysisBox.y);
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
      const overflow = await hasHorizontalOverflow(page);
      expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 1);
    }
  });

  test("ModelDetail, Run and Results do not overflow horizontally at 1280, 768 and 375", async ({ page }) => {
    await signIn(page, screenAccount);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    for (const size of [{ width: 1280, height: 800 }, { width: 768, height: 1024 }, { width: 375, height: 812 }]) {
      await page.setViewportSize(size);

      // Design/ModelDetail surface (when the authoring mode is available at this width).
      const designButton = page.getByRole("button", { name: "Design", exact: true });
      if (await designButton.count() > 0 && await designButton.first().isVisible().catch(() => false)) {
        await designButton.first().click();
        await page.getByRole("button", { name: "Draw", exact: true }).waitFor({ timeout: 10_000 }).catch(() => {});
      }
      const detailOverflow = await hasHorizontalOverflow(page);
      expect(detailOverflow.doc, `ModelDetail overflow at ${size.width}`).toBeLessThanOrEqual(detailOverflow.viewport + 1);

      // Run workspace.
      const runButton = page.getByRole("button", { name: "Run", exact: true }).first();
      await runButton.click();
      await page.getByRole("button", { name: /batch run/i }).first().waitFor({ timeout: 10_000 });
      const runOverflow = await hasHorizontalOverflow(page);
      expect(runOverflow.doc, `Run overflow at ${size.width}`).toBeLessThanOrEqual(runOverflow.viewport + 1);

      // Results workspace.
      const resultsButton = page.getByRole("button", { name: "Results", exact: true }).first();
      await resultsButton.click();
      await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
      const resultsOverflow = await hasHorizontalOverflow(page);
      expect(resultsOverflow.doc, `Results overflow at ${size.width}`).toBeLessThanOrEqual(resultsOverflow.viewport + 1);
    }
  });
});
