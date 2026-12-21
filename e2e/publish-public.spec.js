// E2E-PUBLISH-PUBLIC: publish a model through the Access tab with real local
// Supabase, open its public link logged out, verify a later draft settings
// change is not exposed until publish, then withdraw and verify it disappears.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  makeAccount,
  openTemplate,
  signIn,
} from "./support/app.js";

test.describe("Publish and public page", () => {
  let service;
  let account;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-publish", "Publish Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("publish → logged-out public page → draft change hidden → withdraw", async ({ page, browser }) => {
    await signIn(page, account);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const { data: models, error: modelError } = await service
      .from("des_models").select("id, name").eq("owner_id", account.id);
    expect(modelError).toBeNull();
    const model = models.find(m => m.name === "M/M/1 Queue");
    expect(model).toBeTruthy();

    const title = "E2E Published Queue";
    const summary = "Public summary for the E2E published model";
    const description = "This description is part of the published snapshot.";

    await page.getByRole("button", { name: "Access", exact: true }).first().click();
    await page.getByRole("button", { name: /set up publishing/i }).click();
    await expect(page.getByLabel("Published title")).toBeVisible({ timeout: 15_000 });

    await page.getByLabel("Published title").fill(title);
    await page.getByLabel("Published summary").fill(summary);
    await page.getByLabel("Published description").fill(description);
    await page.getByLabel("Published category").selectOption("education");
    await page.getByLabel("Release notes").fill("Initial E2E published release");
    await page.getByLabel(/i understand this model becomes publicly readable/i).check();
    await page.getByRole("button", { name: /^publish$/i }).click();

    await expect(page.getByRole("button", { name: /publish again/i })).toBeVisible({ timeout: 20_000 });
    await expect.poll(async () => {
      const { data } = await service
        .from("published_models").select("status, title, released_version_id")
        .eq("model_id", model.id).maybeSingle();
      return data?.status || null;
    }, { timeout: 15_000 }).toBe("published");

    const { data: publishedRow } = await service
      .from("published_models").select("status, title, released_version_id")
      .eq("model_id", model.id).maybeSingle();
    expect(publishedRow.title).toBe(title);
    expect(publishedRow.released_version_id).toBeTruthy();

    // Open the public link in a brand-new context with no login session.
    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    const baseURL = new URL(page.url()).origin;
    const publicUrl = `${baseURL}/#/published/${model.id}`;
    await publicPage.goto(publicUrl);
    await expect(publicPage.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
    await expect(publicPage.getByText(summary)).toBeVisible();
    await expect(publicPage.getByText(/release v1/).first()).toBeVisible();
    await expect(publicPage.getByText("by Publish Tester", { exact: true })).toBeVisible();
    // Explore is the default mode: the working simulator is reachable first.
    await expect(publicPage.getByRole("button", { name: /run the simulation/i })).toBeVisible();
    // About holds the documentation, one click away.
    await publicPage.getByRole("tab", { name: /about this model/i }).click();
    await expect(publicPage.getByText(description)).toBeVisible();
    await publicPage.getByRole("tab", { name: /^explore$/i }).click();

    // Change the publish settings as a draft and save — the public snapshot
    // must not change until Publish again is pressed.
    const draftTitle = "Draft title that must not be public yet";
    await page.getByLabel("Published title").fill(draftTitle);
    await page.getByRole("button", { name: /save settings/i }).click();
    await expect.poll(async () => {
      const { data } = await service
        .from("published_models").select("title").eq("model_id", model.id).maybeSingle();
      return data?.title || null;
    }, { timeout: 10_000 }).toBe(draftTitle);

    await publicPage.reload();
    await expect(publicPage.getByRole("heading", { name: title })).toBeVisible();
    await expect(publicPage.getByRole("heading", { name: draftTitle })).toHaveCount(0);

    // Withdraw — the public link stops resolving (generic unavailable page).
    await page.getByRole("button", { name: /^withdraw$/i }).click();
    await expect.poll(async () => {
      const { data } = await service
        .from("published_models").select("status").eq("model_id", model.id).maybeSingle();
      return data?.status || null;
    }, { timeout: 10_000 }).toBe("withdrawn");

    await publicPage.reload();
    await expect(publicPage.getByText(/This model isn't available/i)).toBeVisible({ timeout: 15_000 });
    await expect(publicPage.getByRole("heading", { name: title })).toHaveCount(0);

    await publicContext.close();
  });
});
