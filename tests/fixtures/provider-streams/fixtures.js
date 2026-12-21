// Shared provider stream fixtures for Sprint 100 Phase 4 (F100.10).
//
// Raw upstream SSE payloads are consumed by Vitest (tests/llm/stream-normalizer.test.js),
// Deno (supabase/functions/llm-proxy/index.test.ts) and, for the canonical browser
// stream, Playwright (e2e/ai-streaming.spec.js via e2e/support/fake-llm-proxy.js).
// Keep these strings plain JS so both Node/Vitest and Deno can import them without
// read permissions or loader flags.

export const PROVIDER_STREAM_FIXTURES = Object.freeze([
  {
    id: "anthropic-text-deltas",
    description: "Anthropic content block deltas with message start/stop events",
    raw:
      `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_fixture"}}\n\n` +
      `event: content_block_start\ndata: {"type":"content_block_start","content_block":{"type":"text","text":""}}\n\n` +
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Flow "}}\n\n` +
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"streams "}}\n\n` +
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"safely."}}\n\n` +
      `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
    expected: [
      { text: "Flow " },
      { text: "streams " },
      { text: "safely." },
      "[DONE]",
    ],
  },
  {
    id: "openai-chat-crlf",
    description: "OpenAI chat delta stream with CRLF line endings",
    raw:
      `data: {"choices":[{"delta":{"content":"OpenAI "}}]}\r\n\r\n` +
      `data: {"choices":[{"delta":{"content":"chat."}}]}\r\n\r\n` +
      `data: [DONE]\r\n\r\n`,
    expected: [{ text: "OpenAI " }, { text: "chat." }, "[DONE]"],
  },
  {
    id: "openai-responses-crlf-trailing",
    description: "OpenAI Responses events with CRLF and a trailing event with no blank line",
    raw:
      `event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"Responses "}\r\n\r\n` +
      `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"API"}\n\n` +
      `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":" tail"}`,
    expected: [{ text: "Responses " }, { text: "API" }, { text: " tail" }, "[DONE]"],
  },
  {
    id: "google-candidates-crlf",
    description: "Google/Zen candidate stream with CRLF",
    raw:
      `data: {"candidates":[{"content":{"parts":[{"text":"Gemini "}]}}]}\r\n\r\n` +
      `data: {"candidates":[{"content":{"parts":[{"text":"candidate."}]}}]}\r\n\r\n`,
    expected: [{ text: "Gemini " }, { text: "candidate." }, "[DONE]"],
  },
  {
    id: "anthropic-error-event",
    description: "Anthropic error event becomes a canonical error event",
    raw:
      `event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n`,
    expected: [{ error: "Overloaded" }, "[DONE]"],
  },
  {
    id: "anthropic-max-tokens-truncation",
    description: "Anthropic stop_reason=max_tokens emits truncation metadata",
    raw:
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Partial"}}\n\n` +
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n`,
    expected: [{ text: "Partial" }, { truncated: true }, "[DONE]"],
  },
  {
    id: "anthropic-unicode-crlf",
    description: "Multi-byte UTF-8 text split across arbitrary byte boundaries",
    raw:
      `event: content_block_delta\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Héllo 🌍"}}\r\n\r\n`,
    expected: [{ text: "Héllo 🌍" }, "[DONE]"],
  },
]);

export const JSON_PAYLOAD_FIXTURES = Object.freeze([
  {
    id: "anthropic-content-array",
    payload: { content: [{ type: "text", text: "Anthropic hi" }] },
    expected: { content: [{ type: "text", text: "Anthropic hi" }] },
  },
  {
    id: "openai-chat-message",
    payload: { choices: [{ message: { content: "OpenAI hi" } }] },
    expected: { content: [{ type: "text", text: "OpenAI hi" }] },
  },
  {
    id: "openai-responses-output",
    payload: { output: [{ content: [{ type: "output_text", text: "Responses hi" }] }] },
    expected: { content: [{ type: "text", text: "Responses hi" }] },
  },
  {
    id: "google-candidates",
    payload: { candidates: [{ content: { parts: [{ text: "Google hi" }] } }] },
    expected: { content: [{ type: "text", text: "Google hi" }] },
  },
  {
    id: "flow-structured-json-passthrough",
    payload: { intent: "clarify", questions: ["Which queue?"] },
    expected: { intent: "clarify", questions: ["Which queue?"] },
  },
]);

/** Serialise canonical proxy events the same way llm-proxy's normaliser does. */
export function canonicalSse(events = []) {
  return events.map(event => {
    const data = event === "[DONE]" ? "[DONE]" : JSON.stringify(event);
    return `data: ${data}\n\n`;
  }).join("");
}

// Canonical proxy responses (already normalised) streamed to the browser by the
// Playwright fake proxy. The success text deliberately uses the analysis heading
// that AdaptiveBatchPanel's preamble stripper expects.
export const BROWSER_STREAM_FIXTURES = Object.freeze({
  success: {
    id: "browser-explore-success",
    events: [
      { text: "### Bottlenecks\n" },
      { text: "The model is " },
      { text: "stable and ready." },
      "[DONE]",
    ],
    raw: canonicalSse([
      { text: "### Bottlenecks\n" },
      { text: "The model is " },
      { text: "stable and ready." },
      "[DONE]",
    ]),
    expectedText: "The model is stable and ready.",
  },
  error: {
    id: "browser-explore-error",
    events: [{ error: "Simulated staging proxy outage" }, "[DONE]"],
    raw: canonicalSse([{ error: "Simulated staging proxy outage" }, "[DONE]"]),
    expectedError: "Simulated staging proxy outage",
  },
});
