// E2E-HISTORY-EXPORT: run twice, verify Results → History summary and table,
// download the history JSON export and the full-results JSON export, and check
// the downloaded payloads against the saved run.
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import {
  cleanup,
  getService,
  goToSection,
  makeAccount,
  openTemplate,
  signIn,
  waitForLatestRun,
} from "./support/app.js";

test.describe("History and export", () => {
  let service;
  let account;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-history", "History Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("run history summary, history JSON export and full results JSON export are real and consistent", async ({ page }) => {
    await signIn(page, account);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const { data: models, error: modelError } = await service
      .from("des_models").select("id, name").eq("owner_id", account.id);
    expect(modelError).toBeNull();
    const model = models.find(m => m.name === "M/M/1 Queue");
    expect(model).toBeTruthy();

    const initialRuns = await waitForLatestRun(service, model.id);
    const initialCount = initialRuns.length;

    // Run once more so history has at least two entries.
    await goToSection(page, "Run");
    await page.getByRole("button", { name: /batch run/i }).click();
    await expect.poll(async () => {
      const { data } = await service.from("simulation_runs").select("id").eq("model_id", model.id);
      return (data || []).length;
    }, { timeout: 30_000 }).toBeGreaterThan(initialCount);

    const runs = await waitForLatestRun(service, model.id, initialCount + 1);
    const latest = runs[0];
    const latestServed = latest.results_json?.summary?.served ?? latest.total_served;
    expect(latestServed).toBeGreaterThan(0);

    // Results → History.
    await goToSection(page, "Results");
    await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const summary = page.getByLabel("Run history summary");
    await expect(summary).toBeVisible({ timeout: 15_000 });
    await expect(summary).toContainText(/CUSTOMERS SERVED/i);
    await expect(summary).toContainText(String(latestServed));
    await expect(page.getByRole("columnheader", { name: "Actions" })).toBeVisible();
    const exportListButton = page.getByRole("button", { name: /export list/i });
    await expect(exportListButton).toBeEnabled();

    // Download history list JSON.
    await exportListButton.click();
    const historyDownloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export as JSON", exact: true }).click();
    const historyDownload = await historyDownloadPromise;
    expect(historyDownload.suggestedFilename()).toMatch(/\.json$/i);
    const historyPayload = JSON.parse(await fs.readFile(await historyDownload.path(), "utf8"));
    expect(historyPayload.schema).toBe("simmodlr.run-history.v1");
    expect(historyPayload.model).toMatchObject({ id: model.id, name: "M/M/1 Queue" });
    expect(historyPayload.runs.length).toBeGreaterThanOrEqual(initialCount + 1);
    expect(historyPayload.runs.some(run => run.id === latest.id)).toBe(true);
    expect(historyPayload.runs.find(run => run.id === latest.id).totalServed).toBe(latestServed);

    // Results → Summary → Export ▾ → Full model results (.json).
    await page.getByRole("button", { name: "Summary", exact: true }).first().click();
    await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
    await page.getByRole("button", { name: /^Export/i }).first().click();
    const resultsDownloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /full model results \(\.json\)/i }).click();
    const resultsDownload = await resultsDownloadPromise;
    expect(resultsDownload.suggestedFilename()).toMatch(/\.json$/i);
    const resultsPayload = JSON.parse(await fs.readFile(await resultsDownload.path(), "utf8"));
    expect(resultsPayload.schema).toBe("simmodlr.results.v1");
    expect(resultsPayload.model?.name).toBe("M/M/1 Queue");
    expect(resultsPayload.results?.summary?.served).toBe(latestServed);
  });
});
