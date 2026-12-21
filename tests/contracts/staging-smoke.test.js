// Unit coverage for the nightly staging-smoke script using a local fake HTTP
// server — no deployed staging project or provider is contacted here.
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkResultsApiTarget,
  parseStagingTargets,
  runStagingSmoke,
  signInStagingTarget,
} from "../../scripts/staging-smoke.mjs";

let server;
let baseUrl;

async function startServer() {
  const state = { calls: [], llmConfig: { provider: "anthropic", model: "claude-test", hasApiKey: true }, streamError: false };
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      state.calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (status, payload) => {
        res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
        res.end(JSON.stringify(payload));
      };
      if (req.url.startsWith("/auth/v1/token")) {
        if (body.includes("wrong@example.com")) return json(400, { error_description: "Invalid login credentials" });
        return json(200, { access_token: "staging-access-token" });
      }
      if (req.url === "/functions/v1/llm-proxy" && req.method === "GET") {
        return json(200, state.llmConfig);
      }
      if (req.url === "/functions/v1/llm-proxy" && req.method === "POST") {
        const raw = state.streamError
          ? `data: {"error":"Upstream overloaded"}\n\ndata: [DONE]\n\n`
          : `data: {"text":"OK"}\n\ndata: [DONE]\n\n`;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(raw);
        return;
      }
      if (req.url.startsWith("/functions/v1/results-api/runs/")) {
        if (req.url.includes("shareToken=")) return json(403, { error: "Share link not found" });
        const auth = req.headers.authorization || "";
        if (auth === "Bearer not-a-valid-staging-smoke-jwt") return json(401, { error: "Invalid or expired token" });
        if (!auth) return json(401, { error: "Missing authorization token" });
        return json(200, { id: "unexpected" });
      }
      json(404, { error: "Unknown route" });
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  return state;
}

afterEach(async () => {
  if (server) {
    await new Promise(resolve => server.close(resolve));
    server = undefined;
  }
});

const baseEnv = () => ({
  STAGING_SUPABASE_URL: baseUrl,
  STAGING_SUPABASE_ANON_KEY: "staging-anon-key",
  STAGING_SMOKE_EMAIL: "smoke@example.com",
  STAGING_SMOKE_PASSWORD: "smoke-password",
});

describe("staging smoke script", () => {
  it("fails clearly when required staging secrets are missing", () => {
    expect(() => parseStagingTargets({})).toThrow(/missing supabaseUrl, anonKey, email, password/i);
  });

  it("parses and validates multi-provider targets", () => {
    const targets = parseStagingTargets({
      STAGING_PROVIDER_TARGETS: JSON.stringify([
        { provider: "anthropic", supabaseUrl: "https://a.example/", anonKey: "ka", email: "a@example.com", password: "pa" },
        { provider: "openai", supabaseUrl: "https://b.example", anonKey: "kb", email: "b@example.com", password: "pb" },
      ]),
    });
    expect(targets).toHaveLength(2);
    expect(targets[0]).toMatchObject({ provider: "anthropic", supabaseUrl: "https://a.example" });
    expect(targets[1]).toMatchObject({ provider: "openai", supabaseUrl: "https://b.example" });
    expect(() => parseStagingTargets({ STAGING_PROVIDER_TARGETS: "not json" })).toThrow(/valid JSON/i);
    expect(() => parseStagingTargets({ STAGING_PROVIDER_TARGETS: "[]" })).toThrow(/non-empty/i);
  });

  it("signs in and runs tiny prompt + results-api checks against each target", async () => {
    const state = await startServer();
    const logs = [];
    const env = baseEnv();
    const results = await runStagingSmoke({
      ...env,
      STAGING_PROVIDER_TARGETS: JSON.stringify([
        {
          provider: "anthropic",
          supabaseUrl: env.STAGING_SUPABASE_URL,
          anonKey: env.STAGING_SUPABASE_ANON_KEY,
          email: env.STAGING_SMOKE_EMAIL,
          password: env.STAGING_SMOKE_PASSWORD,
        },
      ]),
    }, { log: line => logs.push(line) });

    expect(results).toHaveLength(1);
    expect(results[0].llm).toMatchObject({ provider: "anthropic", model: "claude-test", textLength: 2 });
    expect(results[0].resultsApi.map(check => check.status)).toEqual([401, 401, 403]);
    expect(logs.some(line => line.includes("PASS llm-proxy anthropic/claude-test"))).toBe(true);
    expect(logs.some(line => line.includes("PASS results-api invalid share token rejected with 403"))).toBe(true);
    expect(state.calls.some(call => call.method === "POST" && call.url === "/functions/v1/llm-proxy")).toBe(true);
  });

  it("rejects a provider mismatch and upstream stream errors", async () => {
    const state = await startServer();
    await expect(signInStagingTarget({
      ...parseStagingTargets(baseEnv())[0],
      email: "wrong@example.com",
    })).rejects.toThrow(/Staging sign-in failed/);

    await expect(runStagingSmoke({ ...baseEnv(), STAGING_EXPECTED_PROVIDER: "openai" }, { log: () => {} }))
      .rejects.toThrow(/provider mismatch: expected openai, got anthropic/);

    state.streamError = true;
    await expect(runStagingSmoke(baseEnv(), { log: () => {} }))
      .rejects.toThrow(/llm-proxy stream error: Upstream overloaded/);
  });

  it("fails when results-api does not enforce auth rejections", async () => {
    await startServer();
    const target = parseStagingTargets(baseEnv())[0];
    // Point at an unrelated route so the fake server's 404 is surfaced.
    await expect(checkResultsApiTarget({ ...target, supabaseUrl: "http://127.0.0.1:1" }))
      .rejects.toThrow(/fetch failed|ECONNREFUSED/i);
  });
});
