// E2E-AI-STREAM: Explore's browser streaming path against a fake local proxy
// that delivers canonical SSE bytes in tiny delayed chunks. First analysis
// returns the shared error event (error state + Retry), Retry returns the shared
// success event (complete streamed text). No real provider is called.
import { test, expect } from "@playwright/test";
import {
  cleanup,
  getService,
  makeAccount,
  openSavedModel,
  openTemplate,
  signIn,
} from "./support/app.js";
import { startFakeLlmProxy } from "./support/fake-llm-proxy.js";
import { BROWSER_STREAM_FIXTURES } from "../tests/fixtures/provider-streams/fixtures.js";

async function latestModel(service, userId) {
  const { data, error } = await service
    .from("des_models").select("id, model_json").eq("owner_id", userId)
    .order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return data[0];
}

test.describe("AI streaming", () => {
  let service;
  let account;
  let fakeProxy;

  test.beforeAll(async () => {
    service = getService();
    account = await makeAccount(service, "e2e-ai-stream", "AI Stream Tester");
  });

  test.afterEach(async () => {
    if (fakeProxy) {
      await fakeProxy.close();
      fakeProxy = null;
    }
  });

  test.afterAll(async () => {
    await cleanup(service, [account]);
  });

  test("error event shows retry, and retried fragmented SSE completes the streamed analysis", async ({ page }) => {
    let batchAnalysisCalls = 0;
    fakeProxy = await startFakeLlmProxy({
      resolve: (body) => {
        let kind = null;
        try { kind = JSON.parse(body).kind; } catch { /* not JSON */ }
        if (kind === "batch_analysis") {
          batchAnalysisCalls += 1;
          return batchAnalysisCalls === 1
            ? { raw: BROWSER_STREAM_FIXTURES.error.raw, chunkSize: 2, chunkDelayMs: 2 }
            : { raw: BROWSER_STREAM_FIXTURES.success.raw, chunkSize: 3, chunkDelayMs: 4 };
        }
        // Background narrative prefetches (e.g. Overview descriptions) get a
        // harmless canonical response so they never consume the batch fixtures.
        return { raw: `data: {"text":"Background AI stub."}\n\ndata: [DONE]\n\n`, chunkSize: 64, chunkDelayMs: 1 };
      },
    });

    await page.route("**/functions/v1/llm-proxy**", route =>
      route.continue({ url: `${fakeProxy.url}/functions/v1/llm-proxy` })
    );

    await signIn(page, account);
    await openTemplate(page, "M/M/1 Queue");
    await expect(page.getByText(/results saved/i).first()).toBeVisible({ timeout: 30_000 });

    const model = await latestModel(service, account.id);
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

    // The adaptive batch may pause at its 100-replication checkpoint; stop there
    // so it proceeds to the streamed analysis with the completed results.
    const checkpointStop = page.getByRole("button", { name: /stop here/i });
    const errorBanner = dialog.getByText(BROWSER_STREAM_FIXTURES.error.expectedError);
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      if (await checkpointStop.isVisible().catch(() => false)) {
        await checkpointStop.click();
        break;
      }
      if (await errorBanner.isVisible().catch(() => false)) break;
      await page.waitForTimeout(150);
    }

    // First response: fragmented canonical error event → error state + Retry.
    await expect(errorBanner).toBeVisible({ timeout: 45_000 });
    const retryButton = dialog.getByRole("button", { name: /retry analysis/i });
    await expect(retryButton).toBeVisible();

    // Retry: second response streams the success fixture in small chunks.
    await retryButton.click();
    await expect(dialog.getByText(BROWSER_STREAM_FIXTURES.success.expectedText)).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole("button", { name: /retry analysis/i })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: /view results/i })).toBeVisible();

    const posts = fakeProxy.postRequests;
    const batchPosts = posts.filter(request => {
      try { return JSON.parse(request.body).kind === "batch_analysis"; } catch { return false; }
    });
    expect(batchPosts).toHaveLength(2);
    expect(posts.every(request => request.url.includes("/functions/v1/llm-proxy"))).toBe(true);
    expect(batchPosts[0].body).toContain("messages");
  });
});
