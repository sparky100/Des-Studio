import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callLLMOnce, callModelBuilder, streamModelBuilder, streamNarrative } from "../../src/llm/apiClient.js";
import { supabase } from "../../src/db/supabase.js";

function makeStream(text) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: {"delta":{"text":"${text}"}}\n\n`));
      controller.close();
    },
  });
}

function makeStreamFromChunks(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function splitBytes(text, sizes = [1, 2, 3, 5, 7]) {
  const bytes = new TextEncoder().encode(text);
  const chunks = [];
  let offset = 0;
  let index = 0;
  while (offset < bytes.length) {
    const size = sizes[index % sizes.length];
    chunks.push(bytes.slice(offset, offset + size));
    offset += size;
    index += 1;
  }
  return chunks;
}

function sseResponse(body, contentType = "text/event-stream") {
  return {
    ok: true,
    headers: { get: (name) => (name.toLowerCase() === "content-type" ? contentType : null) },
    body,
  };
}

describe("LLM API client", () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: makeStream("hello"),
    });
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { access_token: "token-1" } },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the provider-neutral request contract while preserving streaming callbacks", async () => {
    const onToken = vi.fn();
    const onComplete = vi.fn();

    await streamNarrative(
      {
        kind: "comparison",
        messages: [{ role: "user", content: "Compare runs" }],
        max_tokens: 550,
      },
      { onToken, onComplete }
    );

    expect(global.fetch).toHaveBeenCalledOnce();
    const [, options] = global.fetch.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body).toEqual(expect.objectContaining({
      version: "2026-05-05",
      kind: "comparison",
      maxTokens: 550,
      stream: true,
      responseFormat: "text",
    }));
    expect(body).not.toHaveProperty("model");
    expect(body).not.toHaveProperty("provider");
    expect(options.headers.Authorization).toBe("Bearer token-1");
    expect(onToken).toHaveBeenCalledWith("hello");
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("uses the full model-builder token budget for complete JSON proposals", async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        intent: "clarify",
        questions: ["How many servers?"],
        proposedModel: null,
        explanation: "One detail is needed.",
      }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build a clinic" }], vi.fn(), vi.fn());

    const [, options] = global.fetch.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body).toEqual(expect.objectContaining({
      kind: "model_builder",
      maxTokens: 8000,
      stream: false,
      responseFormat: "json",
    }));
  });

  it("reports malformed model-builder JSON with a user-facing error", async () => {
    const onError = vi.fn();
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({ content: [{ text: '{"intent":"build","explanation":"' }] }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build a clinic" }], vi.fn(), onError);

    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0].message).toMatch(/incomplete or invalid model JSON/i);
  });

  it("treats a plain-text reply with no JSON braces at all as an implicit clarifying question, not an error", async () => {
    // A model that drifts into prose instead of the required envelope (e.g. asking
    // a follow-up question in markdown) should surface as a normal clarify turn,
    // not the generic "invalid model JSON" error — that message is misleading when
    // nothing was ever an attempted JSON payload.
    const onComplete = vi.fn();
    const onError = vi.fn();
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        content: [{ text: "**For the repair customers**, do they wait in-shop or drop off the bike?" }],
      }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build a bike shop" }], onComplete, onError);

    expect(onError).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: "clarify",
        questions: "**For the repair customers**, do they wait in-shop or drop off the bike?",
        proposedModel: null,
      }),
    );
  });

  it("extracts model builder JSON from code fences with surrounding text", async () => {
    const onComplete = vi.fn();
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        content: [{
          text: 'Some prose before\n```json\n{"intent":"build","proposedModel":null,"explanation":"test"}\n```\nand after',
        }],
      }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build" }], onComplete, vi.fn());
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "build", explanation: "test" }),
    );
  });

  it("extracts model builder JSON when LLM adds prose before the JSON", async () => {
    const onComplete = vi.fn();
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        content: [{
          text: 'Here is your model: {"intent":"build","proposedModel":null,"explanation":"test"}',
        }],
      }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build" }], onComplete, vi.fn());
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "build", explanation: "test" }),
    );
  });

  it("extracts model builder JSON from <json> tags with surrounding text", async () => {
    const onComplete = vi.fn();
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({
        content: [{
          text: '<json>{"intent":"build","proposedModel":null,"explanation":"test"}</json>',
        }],
      }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build" }], onComplete, vi.fn());
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ intent: "build", explanation: "test" }),
    );
  });

  it("extracts nested model JSON from multi-line llm output", async () => {
    const onComplete = vi.fn();
    const payload = {
      intent: "build",
      proposedModel: {
        entityTypes: [{ name: "Customer", role: "customer" }],
        queues: [{ name: "Queue", discipline: "FIFO" }],
        bEvents: [{ name: "Arrive", effect: ["ARRIVE(Customer, Queue)"], scheduledTime: "0" }],
      },
      explanation: "A simple model.",
    };
    global.fetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue({ intent: "build", ...payload }),
    });

    await callModelBuilder("system", [{ role: "user", content: "Build" }], onComplete, vi.fn());
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ intent: "build" }));
    expect(onComplete.mock.calls[0][0].proposedModel.entityTypes).toHaveLength(1);
  });

  it("sends the query kind through the provider-neutral contract", async () => {
    const onToken = vi.fn();
    const onComplete = vi.fn();
    const history = [
      { role: "user", content: "What was the mean wait?" },
      { role: "assistant", content: "8.2 minutes." },
    ];

    await streamNarrative(
      {
        kind: "query",
        messages: [
          { role: "system", content: "You are a results analyst." },
          { role: "user", content: JSON.stringify({ question: "What about the second queue?", data: {} }) },
        ],
        max_tokens: 600,
      },
      { onToken, onComplete }
    );

    const [, options] = global.fetch.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body).toEqual(expect.objectContaining({
      version: "2026-05-05",
      kind: "query",
      maxTokens: 600,
      stream: true,
      responseFormat: "text",
    }));
    expect(onToken).toHaveBeenCalledWith("hello");
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("reassembles SSE events split across arbitrary byte chunks without losing tokens", async () => {
    const expected = "Hello — world ≈ 42% done";
    const sse = [...expected].map(ch =>
      `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: ch } })}\n\n`
    ).join("");
    global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks(splitBytes(sse))));
    const onToken = vi.fn();
    const onComplete = vi.fn();
    const onError = vi.fn();

    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onToken, onComplete, onError }
    );

    expect(onError).not.toHaveBeenCalled();
    expect(onToken.mock.calls.map(call => call[0]).join("")).toBe(expected);
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onComplete.mock.calls[0][0]).toEqual(expect.objectContaining({ text: expected }));
  });

  it("handles CRLF SSE separators, multiple events per chunk, and a trailing event without a blank line", async () => {
    const sse =
      `event: content_block_delta\r\ndata: {"delta":{"text":"Hel"}}\r\n\r\n` +
      `event: content_block_delta\r\ndata: {"delta":{"text":"lo"}}\r\n\r\n` +
      `data: {"delta":{"text":"!"}}`;
    global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks([new TextEncoder().encode(sse)])));
    const onToken = vi.fn();
    const onComplete = vi.fn();
    const onError = vi.fn();

    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onToken, onComplete, onError }
    );

    expect(onError).not.toHaveBeenCalled();
    expect(onToken.mock.calls.map(call => call[0]).join("")).toBe("Hello!");
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("extracts text from Anthropic, OpenAI, Responses, Google, canonical, and legacy streams", async () => {
    const cases = [
      ["Anthropic", `event: content_block_delta\ndata: {"delta":{"text":"Hi"}}\n\n`],
      ["OpenAI chat", `data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n`],
      ["OpenAI responses", `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n`],
      ["Google", `data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\n\n`],
      ["Canonical proxy", `data: {"text":"Hi"}\n\n`],
      ["Legacy completion", `data: {"completion":"Hi"}\n\n`],
    ];
    for (const [label, sse] of cases) {
      global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks(splitBytes(sse))));
      const onToken = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();
      await streamNarrative(
        { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
        { onToken, onComplete, onError }
      );
      expect(onError, label).not.toHaveBeenCalled();
      expect(onToken.mock.calls.map(call => call[0]).join(""), label).toBe("Hi");
      expect(onComplete, label).toHaveBeenCalledOnce();
    }
  });

  it("surfaces SSE error events and HTTP-200 error payloads instead of completing silently", async () => {
    global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks([
      new TextEncoder().encode(`event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n`),
    ])));
    let onToken = vi.fn();
    let onComplete = vi.fn();
    let onError = vi.fn();
    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onToken, onComplete, onError }
    );
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0].message).toMatch(/Overloaded/);
    expect(onComplete).not.toHaveBeenCalled();

    global.fetch.mockResolvedValueOnce({
      ok: true,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ error: { message: "Rate limited" } }),
    });
    onToken = vi.fn();
    onComplete = vi.fn();
    onError = vi.fn();
    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onToken, onComplete, onError }
    );
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0].message).toMatch(/Rate limited/);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("reports an empty stream as an error instead of a blank success", async () => {
    global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks([
      new TextEncoder().encode("data: [DONE]\n\n"),
    ])));
    const onToken = vi.fn();
    const onComplete = vi.fn();
    const onError = vi.fn();
    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onToken, onComplete, onError }
    );
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0].message).toMatch(/empty response/i);
    expect(onComplete).not.toHaveBeenCalled();
    expect(onToken).not.toHaveBeenCalled();
  });

  it("parses non-SSE JSON responses (including provider-native shapes) as a fallback", async () => {
    global.fetch.mockResolvedValueOnce({
      ok: true,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ choices: [{ message: { content: "Hello from JSON" } }] }),
    });
    const onToken = vi.fn();
    const onComplete = vi.fn();
    const onError = vi.fn();
    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onToken, onComplete, onError }
    );
    expect(onError).not.toHaveBeenCalled();
    expect(onToken).toHaveBeenCalledWith("Hello from JSON");
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it("times out a stalled stream and reports the error", async () => {
    global.fetch = vi.fn((url, options = {}) => new Promise((resolve, reject) => {
      options.signal?.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    }));
    const onError = vi.fn();
    await streamNarrative(
      { kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] },
      { onError, timeoutMs: 15 }
    );
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0].message).toMatch(/took too long/i);
  });

  it("passes truncation metadata from a max_tokens stop reason to onComplete", async () => {
    const sse =
      `event: content_block_delta\ndata: {"delta":{"text":"Partial"}}\n\n` +
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n`;
    global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks(splitBytes(sse))));
    const onComplete = vi.fn();
    const onError = vi.fn();
    await streamNarrative(
      { kind: "explainResults", messages: [{ role: "user", content: "Analyse" }] },
      { onComplete, onError }
    );
    expect(onError).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
      text: "Partial",
      truncated: true,
      stopReason: "max_tokens",
    }));
  });

  it("streamModelBuilder uses the same buffered SSE parser", async () => {
    const modelJson = JSON.stringify({ intent: "clarify", questions: ["How many servers?"] });
    const mid = Math.floor(modelJson.length / 2);
    const sse =
      `data: ${JSON.stringify({ delta: { text: modelJson.slice(0, mid) } })}\n\n` +
      `data: ${JSON.stringify({ delta: { text: modelJson.slice(mid) } })}\n\n`;
    global.fetch.mockResolvedValueOnce(sseResponse(makeStreamFromChunks(splitBytes(sse))));
    const onComplete = vi.fn();
    const onError = vi.fn();
    await streamModelBuilder("system", [{ role: "user", content: "Build" }], { onComplete, onError });
    expect(onError).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ intent: "clarify", questions: ["How many servers?"] }));
  });

  it("callLLMOnce extracts text from every provider response shape", async () => {
    const cases = [
      ["Anthropic", { content: [{ type: "text", text: "Anthropic hi" }] }, "Anthropic hi"],
      ["OpenAI chat", { choices: [{ message: { content: "OpenAI hi" } }] }, "OpenAI hi"],
      ["OpenAI responses", { output_text: "Responses hi" }, "Responses hi"],
      ["Google", { candidates: [{ content: { parts: [{ text: "Google hi" }] } }] }, "Google hi"],
      ["Legacy", { completion: "Legacy hi" }, "Legacy hi"],
    ];
    for (const [label, payload, expected] of cases) {
      global.fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => payload,
      });
      const text = await callLLMOnce({ kind: "batch_analysis", messages: [{ role: "user", content: "Analyse" }] });
      expect(text, label).toBe(expected);
    }
  });
});
