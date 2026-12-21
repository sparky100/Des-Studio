// E2E-EXAMPLES-DRAW: import the Santa examples through the real UI, validate,
// inspect Draw cards, run, and check the health flags don't raise false H11.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  goToSection,
  importExample,
  makeAccount,
  signIn,
  waitForLatestRun,
} from "./support/app.js";

test.describe("Examples: Draw cards and Run", () => {
  let service;
  let account;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-examples", "Examples Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("Santa's Grotto imports cleanly, shows accurate Draw cards, runs, and has no H11 false flag", async ({ page }) => {
    await signIn(page, account);
    await importExample(page, "examples/santa-grotto.json");

    await expect(page.getByText(/No major issues found/i).first()).toBeVisible();
    await page.getByRole("button", { name: "Design", exact: true }).click();
    await page.getByRole("button", { name: "Draw", exact: true }).click();

    await expect(page.getByText("Child waits for Elf", { exact: true })).toBeVisible();
    await expect(page.getByText("Child waits for Photographer", { exact: true })).toBeVisible();
    await expect(page.getByText("arrives every ~2 min on average", { exact: true })).toBeVisible();
    await expect(page.getByText("gives up after 8\u201325 min, usually 15", { exact: true })).toBeVisible();
    await expect(page.getByText("takes 1.5\u20132.5 min, usually 2", { exact: true })).toBeVisible();
    await expect(page.getByText("takes 1.2\u20132.4 min, usually 1.8", { exact: true })).toBeVisible();
    await expect(page.getByText("Child exits", { exact: true })).toBeVisible();

    const visitElfNodes = page.locator(".react-flow__node").filter({ hasText: "Visit Elf" });
    await expect(visitElfNodes.first()).toBeVisible();
    for (const node of await visitElfNodes.all()) {
      await expect(node).not.toContainText("service");
    }

    const { data: models, error } = await service
      .from("des_models").select("id, name").eq("owner_id", account.id).order("created_at", { ascending: false });
    expect(error).toBeNull();
    const modelId = models[0].id;

    await goToSection(page, "Run");
    await page.getByRole("button", { name: /batch run/i }).click();
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const runs = await waitForLatestRun(service, modelId);
    const summary = runs[0].results_json?.summary;
    expect(summary.served).toBeGreaterThan(0);

    await goToSection(page, "Results");
    await expect(page.getByText("RESULTS SUMMARY").first()).toBeVisible();
    await expect(page.getByText(/idle for \d+ consecutive time units while arrivals were active/i)).toHaveCount(0);
  });

  test("Santa's Workshop imports cleanly and shows its Draw cards", async ({ page }) => {
    await signIn(page, account);
    await importExample(page, "examples/santa-workshop.json");

    await expect(page.getByText(/No major issues found/i).first()).toBeVisible();
    await page.getByRole("button", { name: "Design", exact: true }).click();
    await page.getByRole("button", { name: "Draw", exact: true }).click();

    await expect(page.getByText("Gift waits for Toy Maker", { exact: true })).toBeVisible();
    await expect(page.getByText("Gift waits for Painter", { exact: true })).toBeVisible();
    await expect(page.getByText("Adds Gift to Build Queue", { exact: true })).toBeVisible();
    await expect(page.getByText("arrives every ~3 min on average", { exact: true })).toBeVisible();
    await expect(page.getByText("takes 2\u20134 min, usually 3", { exact: true })).toBeVisible();
    await expect(page.getByText("2 routes", { exact: true })).toBeVisible();
  });
});
