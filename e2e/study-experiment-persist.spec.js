// E2E-STUDY-ROUNDTRIP and E2E-EXPERIMENT-ROUNDTRIP: configure run settings and
// a study/experiment in the real UI, save to Postgres, reload the browser,
// Load it back, and run it again with the same settings.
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

async function latestModel(service, userId) {
  const { data, error } = await service
    .from("des_models")
    .select("id, name, model_json")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return data[0];
}

test.describe("Study and Experiment persistence", () => {
  let service;
  let studyAccount;
  let experimentAccount;

  test.beforeAll(async () => {
    service = getService();
    studyAccount = await makeAccount(service, "e2e-study", "Study Tester");
    experimentAccount = await makeAccount(service, "e2e-exp", "Experiment Tester");
  });

  test.afterAll(async () => {
    await cleanup(service, [studyAccount, experimentAccount]);
  });

  test("saved Study restores range, seed, run settings and re-runs after reload", async ({ page }) => {
    await signIn(page, studyAccount);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const model = await latestModel(service, studyAccount.id);

    // Configure run settings with a short horizon so the sweep is fast.
    await page.getByRole("button", { name: /setup/i }).click();
    await page.getByLabel("Warm-up period").fill("0");
    await page.getByLabel("Replication count").fill("2");
    await page.getByLabel("Simulation seed").fill("123");
    await page.getByLabel("Run duration").fill("20");
    await page.getByRole("button", { name: /setup/i }).first().click();

    // Configure and run a 1D Study on server count.
    await page.getByRole("button", { name: "Studies", exact: true }).click();
    await page.getByRole("button", { name: /choose parameter/i }).click();
    await page.getByRole("button", { name: /number of server/i }).click();
    await page.getByLabel("Sweep min").fill("1");
    await page.getByLabel("Sweep max").fill("2");
    await page.getByLabel("Sweep step").fill("1");
    await page.getByLabel("Study name").fill("E2E Staffing sweep");
    await page.getByRole("button", { name: /run sweep/i }).click();

    const firstStudy = await expect.poll(async () => {
      const { data } = await service
        .from("studies").select("id, definition, status")
        .eq("model_id", model.id).order("created_at", { ascending: false });
      return data?.[0]?.status === "complete" ? data[0] : null;
    }, { timeout: 30_000 }).toBeTruthy().then(async () => {
      const { data } = await service
        .from("studies").select("id, definition, status")
        .eq("model_id", model.id).order("created_at", { ascending: false });
      return data[0];
    });

    expect(firstStudy.definition.name).toBe("E2E Staffing sweep");
    expect(firstStudy.definition.planType).toBe("grid1d");
    expect(firstStudy.definition.parameters[0].range).toEqual({ min: 1, max: 2, step: 1 });
    expect(firstStudy.definition.runBudget.replicationsPerPoint).toBe(2);
    expect(firstStudy.definition.baseSeed).toBe(123);
    expect(firstStudy.definition.runSettings).toMatchObject({
      warmupPeriod: 0,
      maxSimTime: 20,
      terminationMode: "time",
    });

    // Full browser reload, reopen, load the saved Study back, and re-run it.
    await page.reload();
    await page.getByRole("heading", { name: "Model Library" }).waitFor({ timeout: 20_000 });
    await openSavedModel(page, "M/M/1 Queue");
    await goToSection(page, "Run");
    await page.getByRole("button", { name: "Studies", exact: true }).click();
    await expect(page.getByText("PAST STUDIES")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("E2E Staffing sweep").first()).toBeVisible();
    await page.getByRole("button", { name: /^load$/i }).first().click();

    await expect(page.getByLabel("Sweep min")).toHaveValue("1");
    await expect(page.getByLabel("Sweep max")).toHaveValue("2");
    await expect(page.getByLabel("Sweep step")).toHaveValue("1");
    await expect(page.getByLabel("Study name")).toHaveValue("E2E Staffing sweep");

    const studyCountBefore = (await service.from("studies").select("id").eq("model_id", model.id)).data.length;
    await page.getByRole("button", { name: /run sweep/i }).click();

    await expect.poll(async () => {
      const { data } = await service
        .from("studies").select("id, definition, status")
        .eq("model_id", model.id).order("created_at", { ascending: false });
      return (data || []).filter(row => row.status === "complete").length;
    }, { timeout: 30_000 }).toBeGreaterThan(studyCountBefore);

    const { data: studies } = await service
      .from("studies").select("id, definition, status")
      .eq("model_id", model.id).order("created_at", { ascending: false });
    const secondStudy = studies.find(row => row.status === "complete");
    expect(secondStudy.definition.parameters[0].range).toEqual(firstStudy.definition.parameters[0].range);
    expect(secondStudy.definition.runBudget).toEqual(firstStudy.definition.runBudget);
    expect(secondStudy.definition.baseSeed).toBe(firstStudy.definition.baseSeed);
    expect(secondStudy.definition.runSettings).toEqual(firstStudy.definition.runSettings);
  });

  test("saved Experiment persists settings and overrides, reloads, loads and runs", async ({ page }) => {
    await signIn(page, experimentAccount);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const model = await latestModel(service, experimentAccount.id);
    const serverType = model.model_json.entityTypes.find(type => type.role === "server");

    await goToSection(page, "Run");
    await page.getByRole("button", { name: "Experiments", exact: true }).click();
    await page.getByRole("button", { name: /\+ new experiment/i }).first().click();

    await page.getByLabel("Experiment name").fill("E2E High load");
    await page.getByLabel("Experiment description").fill("Two servers, fixed seed");
    await page.getByLabel("Warm-up period").fill("0");
    await page.getByLabel("Replication count").fill("2");
    await page.getByLabel("Simulation seed").fill("77");
    await page.getByLabel("Run duration").fill("25");

    await page.getByRole("button", { name: "+ Add", exact: true }).click();
    await page.getByRole("button", { name: /number of server/i }).click();
    await page.getByLabel("Override value 1").fill("2");
    await page.getByRole("button", { name: /save experiment/i }).click();

    await expect.poll(async () => {
      const { data } = await service
        .from("experiments").select("id, name, config")
        .eq("model_id", model.id).eq("user_id", experimentAccount.id);
      return data?.[0] || null;
    }, { timeout: 15_000 }).not.toBeNull();

    const { data: experiments } = await service
      .from("experiments").select("id, name, description, config")
      .eq("model_id", model.id).eq("user_id", experimentAccount.id);
    const saved = experiments[0];
    expect(saved.name).toBe("E2E High load");
    expect(saved.description).toBe("Two servers, fixed seed");
    expect(saved.config).toMatchObject({
      replications: 2,
      seed: 77,
      warmupPeriod: 0,
      maxSimTime: 25,
      terminationMode: "time",
    });
    expect(saved.config.overrides).toEqual([{ path: `entityTypes.${serverType.id}.count`, value: 2 }]);

    // Reload, reopen, Load the experiment, and run it.
    await page.reload();
    await page.getByRole("heading", { name: "Model Library" }).waitFor({ timeout: 20_000 });
    await openSavedModel(page, "M/M/1 Queue");
    await goToSection(page, "Run");
    await page.getByRole("button", { name: "Experiments", exact: true }).click();

    await expect(page.getByText("E2E High load").first()).toBeVisible();
    await page.getByRole("button", { name: /^load$/i }).first().click();
    await expect(page.getByRole("button", { name: /batch run/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /1 param/i })).toBeVisible();

    const runsBefore = (await service.from("simulation_runs").select("id").eq("model_id", model.id)).data.length;
    await page.getByRole("button", { name: /batch run/i }).click();
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    await expect.poll(async () => {
      const { data } = await service.from("simulation_runs").select("id").eq("model_id", model.id);
      return (data || []).length;
    }, { timeout: 30_000 }).toBeGreaterThan(runsBefore);

    const { data: runs } = await service
      .from("simulation_runs")
      .select("id, seed, replications, max_simulation_time, warmup_period, results_json")
      .eq("model_id", model.id).order("ran_at", { ascending: false });
    const run = runs[0];
    expect(run.seed).toBe(77);
    expect(run.replications).toBe(2);
    expect(run.max_simulation_time).toBe(25);
    expect(Number(run.warmup_period)).toBe(0);
    expect(run.results_json?.summary?.served ?? run.results_json?.replicationResults?.[0]?.summary?.served).toBeDefined();
  });
});
