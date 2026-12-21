// E2E-AUTHOR-MODEL: author a numeric weighted-Categorical attribute via the
// real Entity Types editor, save, reload from Postgres, and run the model.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  goToSection,
  makeAccount,
  openSavedModel,
  openTemplate,
  signIn,
  waitForLatestRun,
} from "./support/app.js";

test.describe("Author model through editors", () => {
  let service;
  let account;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-author", "Author Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("numeric weighted Categorical attribute survives save + reload and the model still runs", async ({ page }) => {
    await signIn(page, account);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: "Design", exact: true }).click();
    await page.getByRole("button", { name: "Define", exact: true }).click();
    await page.getByRole("button", { name: "Entity Types", exact: true }).click();

    // Expand the first entity card (the customer/arriving type).
    await page.getByRole("button", { name: "Expand" }).first().click();
    await page.getByRole("button", { name: /\+ add attr/i }).first().click();

    const nameInput = page.getByPlaceholder("attrName").first();
    await nameInput.fill("priority");
    await nameInput.press("Enter");

    // Numeric attribute: switch from Distribution to Weighted options.
    await page.getByRole("radio", { name: /^weighted$/i }).click();
    await page.getByRole("button", { name: /\+ add option/i }).click();
    await page.getByRole("button", { name: /\+ add option/i }).click();

    await expect(page.getByLabel("Option 1 value")).toHaveValue("1");
    await expect(page.getByLabel("Option 2 value")).toHaveValue("2");
    await page.getByLabel("Option 1 weight").fill("35");
    await page.getByLabel("Option 2 weight").fill("65");
    await expect(page.getByText(/sampled from weighted options on each arrival/i)).toBeVisible();

    await page.getByRole("button", { name: /save model/i }).click();

    // Wait until Postgres holds the authored attribute.
    await expect.poll(async () => {
      const { data } = await service
        .from("des_models")
        .select("id, model_json")
        .eq("owner_id", account.id)
        .order("created_at", { ascending: false })
        .limit(1);
      const model = data?.[0];
      const customer = model?.model_json?.entityTypes?.find(type => type.role === "customer");
      return customer?.attrDefs?.find(attr => attr.name === "priority") || null;
    }, { timeout: 15_000 }).toMatchObject({
      name: "priority",
      valueType: "number",
      dist: "Categorical",
      distParams: {
        options: [
          { value: 1, weight: 35 },
          { value: 2, weight: 65 },
        ],
      },
    });

    // Full reload, reopen from the library, and run again.
    await page.reload();
    await page.getByRole("heading", { name: "Model Library" }).waitFor({ timeout: 20_000 });
    await openSavedModel(page, "M/M/1 Queue");

    await page.getByRole("button", { name: "Design", exact: true }).click();
    await page.getByRole("button", { name: "Define", exact: true }).click();
    await page.getByRole("button", { name: "Entity Types", exact: true }).click();
    await page.getByRole("button", { name: "Expand" }).first().click();
    await expect(page.getByPlaceholder("attrName").first()).toHaveValue("priority");
    await expect(page.getByText(/sampled from weighted options on each arrival/i).first()).toBeVisible();

    const { data: models, error } = await service
      .from("des_models").select("id").eq("owner_id", account.id).order("created_at", { ascending: false }).limit(1);
    expect(error).toBeNull();
    const modelId = models[0].id;
    const before = await waitForLatestRun(service, modelId);
    const previousCount = before.length;

    await goToSection(page, "Run");
    await page.getByRole("button", { name: /batch run/i }).click();
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const runs = await waitForLatestRun(service, modelId, previousCount + 1);
    expect(runs[0].results_json?.summary?.served ?? runs[0].total_served).toBeGreaterThan(0);
  });
});
