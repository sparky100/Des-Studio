#!/usr/bin/env node
// Nightly staging smoke (Sprint 100 Phase 4 / F100.10; ADR-026 tier 4).
//
// Runs against DEPLOYED staging services only — never PR-blocking. It signs in
// with a dedicated non-production test account, sends one tiny prompt through
// the deployed llm-proxy and checks the results-api auth rejections.
//
// Single target env (default):
//   STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY,
//   STAGING_SMOKE_EMAIL, STAGING_SMOKE_PASSWORD,
//   optional STAGING_EXPECTED_PROVIDER.
//
// Multiple provider deployments: set STAGING_PROVIDER_TARGETS to a JSON array of
//   { "provider": "anthropic", "supabaseUrl": "...", "anonKey": "...",
//     "email": "...", "password": "..." }
// so every configured provider gets its own tiny prompt through its deployed
// llm-proxy. Secrets are read from the environment and never logged.
import { pathToFileURL } from "node:url";

const RESULTS_API_RUN_ID = "00000000-0000-0000-0000-000000000000";
const TINY_PROMPT = Object.freeze({
  version: "2026-05-05",
  kind: "narrative",
  messages: [
    { role: "system", content: "Reply with the single word OK." },
    { role: "user", content: "Reply with OK." },
  ],
  maxTokens: 16,
  stream: true,
  responseFormat: "text",
});

function trimUrl(url) {
  return String(url || "").replace(/\/$/, "");
}

export function parseStagingTargets(env = process.env) {
  const multiRaw = String(env.STAGING_PROVIDER_TARGETS || "").trim();
  if (multiRaw) {
    let parsed;
    try {
      parsed = JSON.parse(multiRaw);
    } catch {
      throw new Error("STAGING_PROVIDER_TARGETS must be valid JSON (array of provider targets).");
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("STAGING_PROVIDER_TARGETS must be a non-empty JSON array.");
    }
    return parsed.map((entry, index) => {
      const target = normalizeTarget({
        provider: entry?.provider || null,
        supabaseUrl: entry?.supabaseUrl || entry?.url,
        anonKey: entry?.anonKey,
        email: entry?.email,
        password: entry?.password,
      }, `STAGING_PROVIDER_TARGETS[${index}]`);
      return target;
    });
  }

  return [normalizeTarget({
    provider: String(env.STAGING_EXPECTED_PROVIDER || "").trim() || null,
    supabaseUrl: env.STAGING_SUPABASE_URL,
    anonKey: env.STAGING_SUPABASE_ANON_KEY,
    email: env.STAGING_SMOKE_EMAIL,
    password: env.STAGING_SMOKE_PASSWORD,
  }, "staging")];
}

function normalizeTarget(target, label) {
  const missing = [];
  if (!target.supabaseUrl) missing.push("supabaseUrl");
  if (!target.anonKey) missing.push("anonKey");
  if (!target.email) missing.push("email");
  if (!target.password) missing.push("password");
  if (missing.length) {
    const secretHint = label === "staging"
      ? "STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY, STAGING_SMOKE_EMAIL, STAGING_SMOKE_PASSWORD"
      : label;
    throw new Error(`Staging smoke is not configured: missing ${missing.join(", ")} (${secretHint}).`);
  }
  return {
    provider: target.provider ? String(target.provider).trim() || null : null,
    supabaseUrl: trimUrl(target.supabaseUrl),
    anonKey: String(target.anonKey),
    email: String(target.email),
    password: String(target.password),
  };
}

async function readJson(response) {
  try { return await response.json(); } catch { return null; }
}

export async function signInStagingTarget(target, fetchImpl = fetch) {
  const response = await fetchImpl(`${target.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: target.anonKey,
    },
    body: JSON.stringify({ email: target.email, password: target.password }),
  });
  const payload = await readJson(response);
  if (!response.ok || !payload?.access_token) {
    const detail = payload?.error_description || payload?.msg || payload?.message || `status ${response.status}`;
    throw new Error(`Staging sign-in failed: ${detail}`);
  }
  return payload.access_token;
}

export function parseCanonicalStream(text) {
  let output = "";
  let sawDone = false;
  const blocks = String(text || "").replace(/\r\n?/g, "\n").split("\n\n");
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") dataLines.push(value);
    }
    const data = dataLines.join("\n").trim();
    if (!data) continue;
    if (data === "[DONE]") { sawDone = true; continue; }
    let parsed;
    try { parsed = JSON.parse(data); } catch { output += data; continue; }
    if (parsed && typeof parsed === "object" && parsed.error) {
      const message = typeof parsed.error === "string" ? parsed.error : parsed.error.message || JSON.stringify(parsed.error);
      throw new Error(`llm-proxy stream error: ${message}`);
    }
    if (parsed && typeof parsed === "object" && typeof parsed.text === "string") output += parsed.text;
  }
  return { text: output, sawDone };
}

function extractNonStreamText(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return payload;
  if (typeof payload?.content === "string") return payload.content;
  if (Array.isArray(payload?.content)) {
    return payload.content.map(part => typeof part?.text === "string" ? part.text : "").join("");
  }
  return "";
}

export async function checkLlmProxyTarget(target, accessToken, fetchImpl = fetch, log = () => {}) {
  const headers = {
    "Content-Type": "application/json",
    apikey: target.anonKey,
    Authorization: `Bearer ${accessToken}`,
  };

  const configResponse = await fetchImpl(`${target.supabaseUrl}/functions/v1/llm-proxy`, { headers });
  const config = await readJson(configResponse);
  if (!configResponse.ok || !config) {
    throw new Error(`llm-proxy GET failed (status ${configResponse.status}).`);
  }
  if (!config.hasApiKey) {
    throw new Error(`llm-proxy provider ${config.provider || "(unknown)"} has no API key configured.`);
  }
  if (target.provider && config.provider !== target.provider) {
    throw new Error(`llm-proxy provider mismatch: expected ${target.provider}, got ${config.provider}.`);
  }

  const promptResponse = await fetchImpl(`${target.supabaseUrl}/functions/v1/llm-proxy`, {
    method: "POST",
    headers,
    body: JSON.stringify(TINY_PROMPT),
  });
  const rawText = await promptResponse.text();
  if (!promptResponse.ok) {
    throw new Error(`llm-proxy tiny prompt failed (status ${promptResponse.status}): ${rawText.slice(0, 300)}`);
  }
  const contentType = (promptResponse.headers.get("content-type") || "").toLowerCase();
  let text = "";
  if (contentType.includes("application/json")) {
    text = extractNonStreamText(JSON.parse(rawText)).trim();
  } else {
    const parsed = parseCanonicalStream(rawText);
    text = parsed.text.trim();
    if (!parsed.sawDone) throw new Error("llm-proxy stream finished without a [DONE] marker.");
  }
  if (!text) throw new Error("llm-proxy tiny prompt returned empty text.");

  const result = { provider: config.provider || "(unknown)", model: config.model || "(unknown)", textLength: text.length };
  log(`PASS llm-proxy ${result.provider}/${result.model} (tiny prompt returned ${result.textLength} chars)`);
  return result;
}

export async function checkResultsApiTarget(target, fetchImpl = fetch, log = () => {}) {
  const base = `${target.supabaseUrl}/functions/v1/results-api`;
  const checks = [
    {
      name: "missing JWT rejected with 401",
      url: `${base}/runs/${RESULTS_API_RUN_ID}`,
      headers: { apikey: target.anonKey },
      expected: 401,
    },
    {
      name: "invalid JWT rejected with 401",
      url: `${base}/runs/${RESULTS_API_RUN_ID}`,
      headers: { apikey: target.anonKey, Authorization: "Bearer not-a-valid-staging-smoke-jwt" },
      expected: 401,
    },
    {
      name: "invalid share token rejected with 403",
      url: `${base}/runs/${RESULTS_API_RUN_ID}?shareToken=not-a-valid-staging-smoke-token`,
      headers: { apikey: target.anonKey },
      expected: 403,
    },
  ];

  const results = [];
  for (const check of checks) {
    const response = await fetchImpl(check.url, { headers: check.headers });
    const body = await readJson(response);
    if (response.status !== check.expected) {
      throw new Error(`results-api ${check.name}: expected ${check.expected}, got ${response.status}${body?.error ? ` (${body.error})` : ""}.`);
    }
    results.push({ name: check.name, status: response.status });
    log(`PASS results-api ${check.name}`);
  }
  return results;
}

export async function runStagingSmoke(env = process.env, { fetchImpl = fetch, log = console.log } = {}) {
  const targets = parseStagingTargets(env);
  const results = [];
  for (const target of targets) {
    const label = target.provider || new URL(target.supabaseUrl).host;
    log(`Staging smoke: ${label}`);
    const token = await signInStagingTarget(target, fetchImpl);
    const llm = await checkLlmProxyTarget(target, token, fetchImpl, log);
    const api = await checkResultsApiTarget(target, fetchImpl, log);
    results.push({ label, llm, resultsApi: api });
  }
  return results;
}

async function main() {
  try {
    const results = await runStagingSmoke();
    const summary = results.map(result =>
      `- ${result.label}: llm-proxy ${result.llm.provider}/${result.llm.model} OK; results-api auth checks OK`
    ).join("\n");
    if (process.env.GITHUB_STEP_SUMMARY) {
      const { appendFileSync } = await import("node:fs");
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Staging smoke passed\n\n${summary}\n`);
    }
    console.log(`Staging smoke passed for ${results.length} target(s).`);
  } catch (error) {
    console.error(`Staging smoke failed: ${error?.message || error}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
