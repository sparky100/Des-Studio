// Deno unit tests for llm-proxy's Deepgram response mapping and the
// platform_config-backed transcription key lookup.
// Run in CI: .github/workflows/edge-functions.yml (deno test --allow-env --allow-net
// --node-modules-dir=auto --no-lock). Importing index.ts starts its Deno.serve listener,
// so --allow-net is needed; outbound fetch calls remain stubbed by the tests.
//
// mapDeepgramResponseToTranscript has no network or Deno.env dependency, so
// it's exercised directly with hand-built response shapes. loadTranscriptionKeys
// does call fetch and read Deno.env, so those tests stub globalThis.fetch and
// use Deno.env.set/delete around each case, restoring both afterward. The
// Whisper/Deepgram upstream-calling paths and the Deno.serve request handler
// still aren't covered by an automated test (same as the rest of this
// function today, and as loadConfig's own equivalent fetch is today), since
// fully exercising those needs a live upstream call or a fuller HTTP mock
// harness this repo doesn't have for llm-proxy yet.

import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  mapDeepgramResponseToTranscript, loadTranscriptionKeys, isBlockedHostname, extractReadableContent,
  anthropicModelTraits, buildAnthropicRequest, REASONING_MIN_MAX_TOKENS,
  normalizeRequest, configForRequest, DEFAULT_BUILD_MAX_TOKENS,
  verifyUser, bearerToken, unauthorizedResponse,
} from "./index.ts";
import { normaliseJsonPayload, normaliseProviderStream } from "./streamNormalizer.ts";
import {
  JSON_PAYLOAD_FIXTURES,
  PROVIDER_STREAM_FIXTURES,
  canonicalSse,
} from "../../../tests/fixtures/provider-streams/fixtures.js";

function withMockedFetch<T>(handler: (url: string) => Response, fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((url: string) => Promise.resolve(handler(url))) as typeof fetch;
  return fn().finally(() => {
    globalThis.fetch = originalFetch;
  });
}

function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  for (const [k, v] of Object.entries(vars)) Deno.env.set(k, v);
  return fn().finally(() => {
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  });
}

Deno.test("maps a diarized Deepgram response into {text, segments}", () => {
  const result = mapDeepgramResponseToTranscript({
    results: {
      channels: [{ alternatives: [{ transcript: "we're short staffed. I think it's the budget." }] }],
      utterances: [
        { speaker: 0, transcript: "we're short staffed." },
        { speaker: 1, transcript: "I think it's the budget." },
      ],
    },
  });

  assertEquals(result, {
    text: "we're short staffed. I think it's the budget.",
    segments: [
      { speaker: "Speaker 1", text: "we're short staffed." },
      { speaker: "Speaker 2", text: "I think it's the budget." },
    ],
  });
});

Deno.test("returns null segments when Deepgram reports no utterances (diarization unavailable/disabled)", () => {
  const result = mapDeepgramResponseToTranscript({
    results: {
      channels: [{ alternatives: [{ transcript: "just one voice here" }] }],
      utterances: [],
    },
  });

  assertEquals(result, { text: "just one voice here", segments: null });
});

Deno.test("returns null segments when the utterances field is missing entirely", () => {
  const result = mapDeepgramResponseToTranscript({
    results: { channels: [{ alternatives: [{ transcript: "no diarization here" }] }] },
  });

  assertEquals(result, { text: "no diarization here", segments: null });
});

Deno.test("drops malformed utterance entries (missing speaker index or empty transcript)", () => {
  const result = mapDeepgramResponseToTranscript({
    results: {
      channels: [{ alternatives: [{ transcript: "fine" }] }],
      utterances: [
        { speaker: 0, transcript: "fine" },
        { speaker: null, transcript: "no speaker index" },
        { speaker: 1, transcript: "" },
      ],
    },
  });

  assertEquals(result, {
    text: "fine",
    segments: [{ speaker: "Speaker 1", text: "fine" }],
  });
});

Deno.test("returns an empty string and null segments for a completely empty response", () => {
  const result = mapDeepgramResponseToTranscript({});
  assertEquals(result, { text: "", segments: null });
});

Deno.test("loadTranscriptionKeys reads both whisper and deepgram keys from platform_config in one request", () =>
  withEnv({ SUPABASE_URL: "https://test.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" }, () =>
    withMockedFetch(
      (url) => {
        assertEquals(url, "https://test.supabase.co/rest/v1/platform_config?key=in.(whisper,deepgram)&select=key,value");
        return new Response(JSON.stringify([
          { key: "whisper", value: { apiKey: "sk-whisper-123" } },
          { key: "deepgram", value: { apiKey: "dg-456" } },
        ]), { status: 200 });
      },
      async () => {
        const result = await loadTranscriptionKeys();
        assertEquals(result, { whisperApiKey: "sk-whisper-123", deepgramApiKey: "dg-456" });
      }
    )
  )
);

Deno.test("loadTranscriptionKeys returns only the keys present when just one row exists", () =>
  withEnv({ SUPABASE_URL: "https://test.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" }, () =>
    withMockedFetch(
      () => new Response(JSON.stringify([{ key: "deepgram", value: { apiKey: "dg-only" } }]), { status: 200 }),
      async () => {
        const result = await loadTranscriptionKeys();
        assertEquals(result, { whisperApiKey: undefined, deepgramApiKey: "dg-only" });
      }
    )
  )
);

Deno.test("loadTranscriptionKeys returns {} when SUPABASE_URL/SERVICE_ROLE_KEY aren't configured", () =>
  withEnv({}, async () => {
    Deno.env.delete("SUPABASE_URL");
    Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    const result = await loadTranscriptionKeys();
    assertEquals(result, {});
  })
);

Deno.test("loadTranscriptionKeys returns {} when the platform_config request fails", () =>
  withEnv({ SUPABASE_URL: "https://test.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" }, () =>
    withMockedFetch(
      () => new Response("db error", { status: 500 }),
      async () => {
        const result = await loadTranscriptionKeys();
        assertEquals(result, {});
      }
    )
  )
);

Deno.test("loadTranscriptionKeys returns {} when fetch itself throws", () =>
  withEnv({ SUPABASE_URL: "https://test.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-key" }, async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => { throw new Error("network down"); }) as unknown as typeof fetch;
    try {
      const result = await loadTranscriptionKeys();
      assertEquals(result, {});
    } finally {
      globalThis.fetch = originalFetch;
    }
  })
);

// isBlockedHostname -- SSRF guard for the URL-import ("fetch_url") action.
// Only covers the naive/literal-hostname case; DNS rebinding (a hostname
// that resolves to a private IP only at fetch time) is a documented,
// unaddressed residual risk -- see the comment on isBlockedHostname itself.
Deno.test("isBlockedHostname blocks localhost and its variants", () => {
  assertEquals(isBlockedHostname("localhost"), true);
  assertEquals(isBlockedHostname("LOCALHOST"), true);
  assertEquals(isBlockedHostname("foo.localhost"), true);
  assertEquals(isBlockedHostname("0.0.0.0"), true);
});

Deno.test("isBlockedHostname blocks IPv4 loopback and RFC1918 private ranges, including the cloud metadata address", () => {
  assertEquals(isBlockedHostname("127.0.0.1"), true);
  assertEquals(isBlockedHostname("127.1.2.3"), true);
  assertEquals(isBlockedHostname("10.0.0.5"), true);
  assertEquals(isBlockedHostname("172.16.0.1"), true);
  assertEquals(isBlockedHostname("172.31.255.255"), true);
  assertEquals(isBlockedHostname("192.168.1.1"), true);
  assertEquals(isBlockedHostname("169.254.169.254"), true); // cloud metadata endpoint
});

Deno.test("isBlockedHostname does not block IPv4 addresses just outside the private ranges", () => {
  assertEquals(isBlockedHostname("172.15.255.255"), false);
  assertEquals(isBlockedHostname("172.32.0.1"), false);
  assertEquals(isBlockedHostname("8.8.8.8"), false);
  assertEquals(isBlockedHostname("1.1.1.1"), false);
});

Deno.test("isBlockedHostname blocks IPv6 loopback, link-local, and unique-local addresses", () => {
  assertEquals(isBlockedHostname("::1"), true);
  assertEquals(isBlockedHostname("fe80::1"), true);
  assertEquals(isBlockedHostname("fc00::1"), true);
  assertEquals(isBlockedHostname("fd12:3456::1"), true);
});

Deno.test("isBlockedHostname allows ordinary public hostnames", () => {
  assertEquals(isBlockedHostname("example.com"), false);
  assertEquals(isBlockedHostname("genn-climate.com"), false);
  assertEquals(isBlockedHostname("www.bbc.co.uk"), false);
});

// extractReadableContent -- boilerplate-stripping extraction for the
// URL-import action, backed by Readability + linkedom.
Deno.test("extractReadableContent returns the article body and strips nav/aside/footer boilerplate", () => {
  const html = `
    <!doctype html>
    <html><head><title>Test Article</title></head>
    <body>
      <nav>Home | About | Contact</nav>
      <aside class="widget">Subscribe to our newsletter! Buy now!</aside>
      <article>
        <h1>Test Article</h1>
        <p>This is the first paragraph of a real article with enough substantive content to be recognized as the main body text by the Readability algorithm, which needs a reasonable amount of text to score this region highly against the surrounding boilerplate.</p>
        <p>This is a second paragraph continuing the discussion with more detail, ensuring there is sufficient text density for extraction to succeed reliably in this test case.</p>
      </article>
      <footer>Copyright 2026. Privacy Policy. Terms of Service.</footer>
    </body></html>
  `;

  const result = extractReadableContent(html);

  assertEquals(result.text.includes("first paragraph"), true);
  assertEquals(result.text.includes("Subscribe to our newsletter"), false);
  assertEquals(result.text.includes("Home | About | Contact"), false);
  assertEquals(result.text.includes("Privacy Policy"), false);
});

Deno.test("extractReadableContent throws a clear error when no readable content can be found", () => {
  assertThrows(
    () => extractReadableContent("<html><body></body></html>"),
    Error,
    "Could not find readable article content",
  );
});

// ── Anthropic model rules (newer-model support) ─────────────────────────────
// Every app shares one configured model, so these pin two things: today's
// models get byte-identical requests, and newer models get only fields they
// accept (a stray `temperature` is a 400 on every 5.x model).

function req(overrides: Record<string, unknown> = {}) {
  return {
    version: "2026-05-05", kind: "narrative", stream: true, responseFormat: "text" as const,
    maxTokens: 450,
    messages: [{ role: "system", content: "You are helpful." }, { role: "user", content: "Hi" }],
    ...overrides,
  };
}
function cfg(model: string, overrides: Record<string, unknown> = {}) {
  return { provider: "anthropic", model, apiKey: "sk-test", temperature: 0.3, ...overrides };
}

Deno.test("anthropicModelTraits: today's models keep temperature and get no new fields", () => {
  for (const model of ["claude-haiku-4-5", "claude-sonnet-4-5", "claude-sonnet-4-6", "claude-opus-4-5", "claude-opus-4-6", "claude-3-5-haiku", "claude-sonnet-4-20250514"]) {
    const t = anthropicModelTraits(model);
    assertEquals(t.acceptsTemperature, true, model);
    assertEquals(t.reasonsByDefault, false, model);
    assertEquals(t.serverFallback, false, model);
  }
});

Deno.test("anthropicModelTraits: Opus 4.7/4.8 and 5.x reject temperature; 5.x reason by default", () => {
  for (const model of ["claude-opus-4-7", "claude-opus-4-8"]) {
    assertEquals(anthropicModelTraits(model).acceptsTemperature, false, model);
    assertEquals(anthropicModelTraits(model).reasonsByDefault, false, model);
  }
  for (const model of ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-sonnet-5", "claude-opus-5", "claude-opus-5-5", "claude-fable-5-1"]) {
    const t = anthropicModelTraits(model);
    assertEquals(t.acceptsTemperature, false, model);
    assertEquals(t.reasonsByDefault, true, model);
    assertEquals(t.supportsEffort, true, model);
  }
});

Deno.test("anthropicModelTraits: effort only from 4.6; server fallback only where it exists", () => {
  assertEquals(anthropicModelTraits("claude-haiku-4-5").supportsEffort, false);
  assertEquals(anthropicModelTraits("claude-sonnet-4-5").supportsEffort, false);
  assertEquals(anthropicModelTraits("claude-sonnet-4-6").supportsEffort, true);
  for (const model of ["claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-1"]) {
    assertEquals(anthropicModelTraits(model).serverFallback, true, model);
  }
  for (const model of ["claude-haiku-5-5", "claude-sonnet-5", "claude-opus-4-8", "claude-haiku-4-5"]) {
    assertEquals(anthropicModelTraits(model).serverFallback, false, model);
  }
});

Deno.test("anthropicModelTraits: an unrecognised id sends only universally-accepted fields", () => {
  const t = anthropicModelTraits("claude-something-new");
  assertEquals(t.acceptsTemperature, false);
  assertEquals(t.supportsEffort, false);
  assertEquals(t.serverFallback, false);
});

Deno.test("buildAnthropicRequest: claude-haiku-4-5 (live today) is unchanged", () => {
  const { headers, body } = buildAnthropicRequest(req(), cfg("claude-haiku-4-5"));
  assertEquals(body, {
    model: "claude-haiku-4-5", system: "You are helpful.",
    messages: [{ role: "user", content: "Hi" }],
    max_tokens: 450, stream: true, temperature: 0.3,
  });
  assertEquals(headers, { "Content-Type": "application/json", "x-api-key": "sk-test", "anthropic-version": "2023-06-01" });
});

Deno.test("buildAnthropicRequest: a request-level effort reaches a 4.6 model, which keeps its temperature", () => {
  const { body } = buildAnthropicRequest(req({ effort: "high" }), cfg("claude-sonnet-4-6"));
  assertEquals(body.temperature, 0.3);
  assertEquals(body.output_config, { effort: "high" });
  assertEquals(body.max_tokens, 450);
  // xhigh doesn't exist before 4.7 — clamped rather than sent as a 400.
  assertEquals(buildAnthropicRequest(req({ effort: "xhigh" }), cfg("claude-opus-4-6")).body.output_config, { effort: "high" });
});

Deno.test("buildAnthropicRequest: claude-haiku-5-5 drops temperature, defaults to low effort, adds reasoning headroom, no fallback", () => {
  const { headers, body } = buildAnthropicRequest(req({ maxTokens: 200 }), cfg("claude-haiku-5-5"));
  assertEquals("temperature" in body, false);
  assertEquals(body.output_config, { effort: "low" });
  assertEquals(body.max_tokens, REASONING_MIN_MAX_TOKENS);
  assertEquals("fallbacks" in body, false);
  assertEquals(headers["anthropic-beta"], undefined);
});

Deno.test("buildAnthropicRequest: a large request keeps its own max_tokens; an explicit effort wins over the default", () => {
  const { body } = buildAnthropicRequest(req({ maxTokens: 8000, effort: "high" }), cfg("claude-opus-5-5"));
  assertEquals(body.max_tokens, 8000);
  assertEquals(body.output_config, { effort: "high" });
});

Deno.test("buildAnthropicRequest: claude-opus-5-5 opts into the server-side refusal fallback", () => {
  const { headers, body } = buildAnthropicRequest(req(), cfg("claude-opus-5-5"));
  assertEquals(body.fallbacks, "default");
  assertEquals(headers["anthropic-beta"], "server-side-fallback-2026-07-01");
});

Deno.test("buildAnthropicRequest: Opus 4.8 drops temperature but gets no effort unless asked", () => {
  const { body } = buildAnthropicRequest(req(), cfg("claude-opus-4-8"));
  assertEquals("temperature" in body, false);
  assertEquals("output_config" in body, false);
  assertEquals(body.max_tokens, 450);
});

// ── Build model: a stronger model for whole-model generation ───────────────

const BASE_CONFIG = { provider: "anthropic", model: "claude-haiku-5-5", apiKey: "k", maxTokensPerRun: 8192 };
const msg = [{ role: "user", content: "hi" }];

Deno.test("configForRequest: model_builder requests use buildModel when one is configured", () => {
  const config = { ...BASE_CONFIG, buildModel: "claude-sonnet-5-5" };
  assertEquals(configForRequest({ kind: "model_builder" }, config).model, "claude-sonnet-5-5");
  assertEquals(configForRequest({ kind: "narrative" }, config).model, "claude-haiku-5-5");
});

Deno.test("configForRequest: without buildModel every request keeps the shared model", () => {
  assertEquals(configForRequest({ kind: "model_builder" }, BASE_CONFIG).model, "claude-haiku-5-5");
});

Deno.test("normalizeRequest: model_builder gets its own token ceiling, not maxTokensPerRun", () => {
  const build = normalizeRequest({ version: "2026-05-05", kind: "model_builder", messages: msg, maxTokens: 16000 }, BASE_CONFIG);
  const other = normalizeRequest({ version: "2026-05-05", kind: "narrative", messages: msg, maxTokens: 16000 }, BASE_CONFIG);
  if (build instanceof Response || other instanceof Response) throw new Error("unexpected Response");
  assertEquals(build.maxTokens, DEFAULT_BUILD_MAX_TOKENS);
  assertEquals(other.maxTokens, 8192);
  const capped = normalizeRequest({ version: "2026-05-05", kind: "model_builder", messages: msg, maxTokens: 30000 }, { ...BASE_CONFIG, buildMaxTokensPerRun: 12000 });
  if (capped instanceof Response) throw new Error("unexpected Response");
  assertEquals(capped.maxTokens, 12000);
});

// ── verifyUser: every non-OPTIONS request must carry a real user's token ──
// fetch and env are injected, so these never touch the network or Deno.env.

const AUTH_DEPS = { supabaseUrl: "https://proj.supabase.co/", anonKey: "anon-key" };

function authFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = ((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(respond(url, init));
  }) as typeof fetch;
  return { fetchImpl, calls };
}

Deno.test("verifyUser: a real user's token resolves to that user via /auth/v1/user", async () => {
  const { fetchImpl, calls } = authFetch(() => new Response(JSON.stringify({ id: "user-123", email: "a@b.c" }), { status: 200 }));
  const user = await verifyUser("Bearer user-access-token", { ...AUTH_DEPS, fetchImpl });
  assertEquals(user, { id: "user-123" });
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, "https://proj.supabase.co/auth/v1/user");
  const headers = calls[0].init?.headers as Record<string, string>;
  assertEquals(headers.apikey, "anon-key");
  assertEquals(headers.Authorization, "Bearer user-access-token");
});

Deno.test("verifyUser: the anon key (Auth answers 401/403) is rejected", async () => {
  for (const status of [401, 403]) {
    const { fetchImpl } = authFetch(() => new Response(JSON.stringify({ msg: "invalid claim: missing sub claim" }), { status }));
    assertEquals(await verifyUser("Bearer anon-key", { ...AUTH_DEPS, fetchImpl }), null);
  }
});

Deno.test("verifyUser: a 200 without a user id is rejected", async () => {
  const { fetchImpl } = authFetch(() => new Response(JSON.stringify({}), { status: 200 }));
  assertEquals(await verifyUser("Bearer token", { ...AUTH_DEPS, fetchImpl }), null);
});

Deno.test("verifyUser: missing or malformed Authorization header is rejected without calling Auth", async () => {
  const { fetchImpl, calls } = authFetch(() => new Response(JSON.stringify({ id: "x" }), { status: 200 }));
  for (const header of [null, "", "Bearer", "Bearer ", "Basic abc", "token-without-scheme"]) {
    assertEquals(await verifyUser(header, { ...AUTH_DEPS, fetchImpl }), null);
  }
  assertEquals(calls.length, 0);
});

Deno.test("verifyUser: a network error reaching Auth is rejected (fails closed)", async () => {
  const fetchImpl = (() => Promise.reject(new TypeError("network down"))) as typeof fetch;
  assertEquals(await verifyUser("Bearer token", { ...AUTH_DEPS, fetchImpl }), null);
});

Deno.test("verifyUser: missing SUPABASE_URL / SUPABASE_ANON_KEY fails closed", async () => {
  const { fetchImpl, calls } = authFetch(() => new Response(JSON.stringify({ id: "x" }), { status: 200 }));
  assertEquals(await verifyUser("Bearer token", { supabaseUrl: "", anonKey: "anon-key", fetchImpl }), null);
  assertEquals(await verifyUser("Bearer token", { supabaseUrl: "https://p.supabase.co", anonKey: "", fetchImpl }), null);
  assertEquals(calls.length, 0);
});

Deno.test("bearerToken: case-insensitive scheme, trims, rejects anything else", () => {
  assertEquals(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assertEquals(bearerToken("bearer abc"), "abc");
  assertEquals(bearerToken("Bearer a b"), null);
  assertEquals(bearerToken(null), null);
});

Deno.test("unauthorizedResponse: 401 JSON with CORS headers", async () => {
  const response = unauthorizedResponse();
  assertEquals(response.status, 401);
  assertEquals(response.headers.get("Content-Type"), "application/json");
  assertEquals(response.headers.get("Access-Control-Allow-Origin"), "*");
  assertEquals(await response.json(), { error: { message: "Sign in to use AI features." } });
});

async function collectNormalisedSse(upstream: string, chunkSizes: number | number[] = 3) {
  const bytes = new TextEncoder().encode(upstream);
  const sizes = Array.isArray(chunkSizes) ? chunkSizes : [chunkSizes];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let offset = 0;
      let index = 0;
      while (offset < bytes.length) {
        const size = Math.max(1, sizes[index % sizes.length] ?? bytes.length);
        controller.enqueue(bytes.slice(offset, offset + size));
        offset += size;
        index += 1;
      }
      controller.close();
    },
  });
  const reader = normaliseProviderStream(stream).getReader();
  const decoder = new TextDecoder();
  let output = "";
  let done = false;
  while (!done) {
    const result = await reader.read();
    done = result.done;
    if (result.value) output += decoder.decode(result.value, { stream: !done });
  }
  return output + decoder.decode();
}

Deno.test("normaliseProviderStream: fragmented Anthropic SSE becomes canonical text deltas", async () => {
  const upstream =
    `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\n` +
    `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n`;
  const output = await collectNormalisedSse(upstream);
  assertEquals(output, `data: {"text":"Hel"}\n\ndata: {"text":"lo"}\n\ndata: [DONE]\n\n`);
});

Deno.test("normaliseProviderStream: OpenAI chat, error events, and non-streaming normalisation", async () => {
  const openai = `data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n`;
  assertEquals(await collectNormalisedSse(openai), `data: {"text":"Hi"}\n\ndata: [DONE]\n\n`);
  const errorStream = `event: error\ndata: {"type":"error","error":{"message":"Overloaded"}}\n\n`;
  assertEquals(await collectNormalisedSse(errorStream), `data: {"error":"Overloaded"}\n\ndata: [DONE]\n\n`);
  assertEquals(normaliseJsonPayload({ choices: [{ message: { content: "Hi" } }] }), {
    content: [{ type: "text", text: "Hi" }],
  });
});

for (const fixture of PROVIDER_STREAM_FIXTURES) {
  Deno.test(`normaliseProviderStream: shared fixture ${fixture.id} is stable across chunk boundaries`, async () => {
    const expected = canonicalSse(fixture.expected);
    assertEquals(await collectNormalisedSse(fixture.raw, 1), expected, `${fixture.id}: 1-byte chunks`);
    const byteLength = new TextEncoder().encode(fixture.raw).length;
    assertEquals(await collectNormalisedSse(fixture.raw, [byteLength]), expected, `${fixture.id}: whole payload`);
    for (let split = 1; split < byteLength; split += 1) {
      assertEquals(
        await collectNormalisedSse(fixture.raw, [split, byteLength - split]),
        expected,
        `${fixture.id}: split at byte ${split}`,
      );
    }
  });
}

for (const fixture of JSON_PAYLOAD_FIXTURES) {
  Deno.test(`normaliseJsonPayload: shared fixture ${fixture.id} normalises consistently`, () => {
    assertEquals(normaliseJsonPayload(fixture.payload), fixture.expected);
  });
}

Deno.test("normaliseProviderStream: every byte split boundary gives identical canonical events", async () => {
  const upstream =
    `event: content_block_delta\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Héllo"}}\r\n\r\n` +
    `data: {"choices":[{"delta":{"content":" world"}}]}\n\n` +
    `event: error\ndata: {"type":"error","error":{"message":"Overloaded"}}\n\n` +
    `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n` +
    `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"tail"}}`;
  const expected =
    `data: {"text":"Héllo"}\n\n` +
    `data: {"text":" world"}\n\n` +
    `data: {"error":"Overloaded"}\n\n` +
    `data: {"truncated":true}\n\n` +
    `data: {"text":"tail"}\n\n` +
    `data: [DONE]\n\n`;
  assertEquals(await collectNormalisedSse(upstream, [upstream.length]), expected);
  const byteLength = new TextEncoder().encode(upstream).length;
  for (let split = 1; split < byteLength; split += 1) {
    assertEquals(
      await collectNormalisedSse(upstream, [split, byteLength - split]),
      expected,
      `split at byte ${split}`,
    );
  }
});

Deno.test("isBlockedHostname blocks IPv4-mapped IPv6, CGNAT, 0.x and internal metadata names", () => {
  assertEquals(isBlockedHostname("[::ffff:7f00:1]"), true); // ::ffff:127.0.0.1 as URL normalises it
  assertEquals(isBlockedHostname("::ffff:10.0.0.1"), true);
  assertEquals(isBlockedHostname("::"), true);
  assertEquals(isBlockedHostname("0.1.2.3"), true);
  assertEquals(isBlockedHostname("100.64.0.1"), true);
  assertEquals(isBlockedHostname("100.128.0.1"), false);
  assertEquals(isBlockedHostname("metadata.google.internal"), true);
  assertEquals(isBlockedHostname("example.com"), false);
});
