import { describe, expect, it } from "vitest";
import {
  extractProviderResponseText,
  normaliseJsonPayload,
  normaliseProviderStream,
} from "../../supabase/functions/llm-proxy/streamNormalizer.ts";
import {
  JSON_PAYLOAD_FIXTURES,
  PROVIDER_STREAM_FIXTURES,
  canonicalSse,
} from "../fixtures/provider-streams/fixtures.js";

function byteStream(text, sizes = [1, 2, 4, 7, 3]) {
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
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function collect(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  while (!done) {
    const result = await reader.read();
    done = result.done;
    if (result.value) text += decoder.decode(result.value, { stream: !done });
  }
  text += decoder.decode();
  return text;
}

function parseCanonical(text) {
  return text
    .split("\n\n")
    .map(block => block.trim())
    .filter(Boolean)
    .map(block => block.replace(/^data:\s*/, ""))
    .filter(Boolean)
    .map(data => (data === "[DONE]" ? "[DONE]" : JSON.parse(data)));
}

describe("llm-proxy stream normalisation", () => {
  it("buffers fragmented Anthropic SSE bytes into canonical text deltas and a done marker", async () => {
    const upstream = `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel —"}}\n\n` +
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n`;
    const output = await collect(normaliseProviderStream(byteStream(upstream)));
    expect(parseCanonical(output)).toEqual([{ text: "Hel —" }, { text: "lo" }, "[DONE]"]);
  });

  it("normalises OpenAI chat, OpenAI Responses, Google, and CRLF streams", async () => {
    const cases = [
      `data: {"choices":[{"delta":{"content":"Hi"}}]}\r\n\r\n`,
      `event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta","delta":"Hi"}\r\n\r\n`,
      `data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\r\n\r\n`,
    ];
    for (const upstream of cases) {
      const output = await collect(normaliseProviderStream(byteStream(upstream)));
      expect(parseCanonical(output)).toEqual([{ text: "Hi" }, "[DONE]"]);
    }
  });

  it("converts provider error events into a canonical error event instead of dropping them", async () => {
    const upstream = `event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n`;
    const output = await collect(normaliseProviderStream(byteStream(upstream)));
    expect(parseCanonical(output)).toEqual([{ error: "Overloaded" }, "[DONE]"]);
  });

  it("emits truncation metadata when the provider stops on max_tokens", async () => {
    const upstream =
      `event: content_block_delta\ndata: {"delta":{"text":"Partial"}}\n\n` +
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n`;
    const output = await collect(normaliseProviderStream(byteStream(upstream)));
    expect(parseCanonical(output)).toEqual([{ text: "Partial" }, { truncated: true }, "[DONE]"]);
  });

  it("normalises non-streaming provider payloads to a content-array response", () => {
    expect(normaliseJsonPayload({ content: [{ type: "text", text: "Anthropic hi" }] })).toEqual({
      content: [{ type: "text", text: "Anthropic hi" }],
    });
    expect(normaliseJsonPayload({ choices: [{ message: { content: "OpenAI hi" } }] })).toEqual({
      content: [{ type: "text", text: "OpenAI hi" }],
    });
    expect(normaliseJsonPayload({ output_text: "Responses hi" })).toEqual({
      content: [{ type: "text", text: "Responses hi" }],
    });
    expect(normaliseJsonPayload({ candidates: [{ content: { parts: [{ text: "Google hi" }] } }] })).toEqual({
      content: [{ type: "text", text: "Google hi" }],
    });
    expect(normaliseJsonPayload({ intent: "clarify", questions: ["q"] })).toEqual({
      intent: "clarify",
      questions: ["q"],
    });
  });

  it("gives identical canonical events for every byte split boundary", async () => {
    const upstream =
      `event: content_block_delta\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Héllo"}}\r\n\r\n` +
      `data: {"choices":[{"delta":{"content":" world"}}]}\n\n` +
      `event: error\ndata: {"type":"error","error":{"message":"Overloaded"}}\n\n` +
      `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n` +
      `event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"tail"}}`;
    const bytes = new TextEncoder().encode(upstream);
    const expected = [
      { text: "Héllo" },
      { text: " world" },
      { error: "Overloaded" },
      { truncated: true },
      { text: "tail" },
      "[DONE]",
    ];
    expect(parseCanonical(await collect(normaliseProviderStream(byteStream(upstream, [bytes.length]))))).toEqual(expected);
    for (let split = 1; split < bytes.length; split += 1) {
      const chunks = [bytes.slice(0, split), bytes.slice(split)];
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      });
      expect(parseCanonical(await collect(normaliseProviderStream(stream))), `split at byte ${split}`).toEqual(expected);
    }
  });

  it("extracts provider response text from every supported shape", () => {
    expect(extractProviderResponseText({ choices: [{ message: { content: "Hi" } }] })).toBe("Hi");
    expect(extractProviderResponseText({ delta: "Hi" })).toBe("Hi");
    expect(extractProviderResponseText({ delta: { text: "Hi" } })).toBe("Hi");
    expect(extractProviderResponseText({ candidates: [{ content: { parts: [{ text: "Hi" }] } }] })).toBe("Hi");
  });

  it.each(PROVIDER_STREAM_FIXTURES)("shared provider fixture $id is stable across chunk boundaries", async (fixture) => {
    const expected = canonicalSse(fixture.expected);
    const bytes = new TextEncoder().encode(fixture.raw);
    expect(await collect(normaliseProviderStream(byteStream(fixture.raw, [1]))), `${fixture.id}: 1-byte chunks`).toBe(expected);
    expect(await collect(normaliseProviderStream(byteStream(fixture.raw, [bytes.length]))), `${fixture.id}: whole payload`).toBe(expected);
    for (let split = 1; split < bytes.length; split += 1) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, split));
          controller.enqueue(bytes.slice(split));
          controller.close();
        },
      });
      expect(
        await collect(normaliseProviderStream(stream)),
        `${fixture.id}: split at byte ${split}`,
      ).toBe(expected);
    }
  });

  it.each(JSON_PAYLOAD_FIXTURES)("shared non-SSE JSON fixture $id normalises consistently", (fixture) => {
    expect(normaliseJsonPayload(fixture.payload)).toEqual(fixture.expected);
  });
});
