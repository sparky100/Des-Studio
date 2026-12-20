// Canonical SSE stream normalisation for llm-proxy.
//
// Upstream providers stream different event formats (Anthropic content blocks,
// OpenAI chat deltas, OpenAI Responses events, Zen/Google candidates). The
// browser should not need to know any of them, so the proxy converts every
// provider stream into one simple SSE format:
//
//   data: {"text":"..."}\n\n
//   data: {"error":"..."}\n\n
//   data: {"truncated":true}\n\n
//   data: [DONE]\n\n
//
// Non-streaming responses are normalised to Anthropic's content-array shape,
// which every existing Flow/Lens/Loop/Compass client understands.

export type CanonicalStreamEvent = {
  text?: string;
  error?: string;
  truncated?: boolean;
};

function providerError(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, any>;
  if (obj.type === "error" || obj.type === "response.failed" || obj.response?.status === "failed") {
    const err = obj.error || obj.response?.error;
    if (typeof err === "string") return err;
    if (err && typeof err.message === "string") return err.message;
    if (typeof obj.message === "string") return obj.message;
    return "Upstream stream error";
  }
  if (obj.error) {
    if (typeof obj.error === "string") return obj.error;
    if (typeof obj.error.message === "string") return obj.error.message;
    try { return JSON.stringify(obj.error); } catch { return "Upstream stream error"; }
  }
  return null;
}

export function extractProviderResponseText(payload: unknown): string {
  if (payload == null) return "";
  if (typeof payload === "string") return payload;
  if (typeof payload !== "object") return "";
  const obj = payload as Record<string, any>;

  // OpenAI Responses streaming events.
  if (typeof obj.delta === "string") return obj.delta;
  // Anthropic content_block_delta.
  if (typeof obj.delta?.text === "string") return obj.delta.text;
  // Anthropic content_block_start.
  if (typeof obj.content_block?.text === "string") return obj.content_block.text;

  // OpenAI chat completions (stream delta or non-stream message).
  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  let text = "";
  for (const choice of choices) {
    const content = choice?.delta?.content ?? choice?.message?.content ?? choice?.text;
    if (typeof content === "string") text += content;
    else if (Array.isArray(content)) {
      text += content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("");
    }
  }
  if (text) return text;

  // OpenAI Responses non-streaming payloads.
  if (typeof obj.output_text === "string") return obj.output_text;
  if (Array.isArray(obj.output)) {
    text = obj.output.map((item: any) => {
      if (Array.isArray(item?.content)) {
        return item.content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("");
      }
      return typeof item?.text === "string" ? item.text : "";
    }).join("");
    if (text) return text;
  }

  // Google Gemini / Zen Google payloads.
  const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts;
    if (Array.isArray(parts)) {
      text += parts.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("");
    } else if (typeof candidate?.text === "string") {
      text += candidate.text;
    }
  }
  if (text) return text;

  // Anthropic non-streaming content arrays, and string content on other APIs.
  if (Array.isArray(obj.content)) {
    text = obj.content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("");
    if (text) return text;
  }
  if (typeof obj.content === "string") return obj.content;
  if (typeof obj.completion === "string") return obj.completion;
  if (typeof obj.text === "string") return obj.text;
  return "";
}

export function extractProviderDelta(payload: unknown): CanonicalStreamEvent | null {
  if (payload == null) return null;
  if (typeof payload === "string") {
    if (payload.trim() === "[DONE]") return null;
    return payload ? { text: payload } : null;
  }
  if (typeof payload !== "object") return null;
  const obj = payload as Record<string, any>;
  const error = providerError(obj);
  if (error) return { error };

  let stopReason: string | null = null;
  if (typeof obj.delta?.stop_reason === "string") stopReason = obj.delta.stop_reason;
  else if (typeof obj.message?.stop_reason === "string") stopReason = obj.message.stop_reason;
  else if (typeof obj.stop_reason === "string") stopReason = obj.stop_reason;
  else {
    const choice = Array.isArray(obj.choices) ? obj.choices[0] : null;
    if (choice && typeof choice.finish_reason === "string") stopReason = choice.finish_reason;
    const candidate = Array.isArray(obj.candidates) ? obj.candidates[0] : null;
    if (!stopReason && candidate && typeof candidate.finishReason === "string") stopReason = candidate.finishReason;
  }
  const truncated = Boolean(
    (stopReason && /max_tokens|max_output_tokens|length/i.test(stopReason))
    || obj.type === "response.incomplete"
    || obj.response?.status === "incomplete"
  );

  const text = extractProviderResponseText(obj);
  if (!text && !truncated) return null;
  return {
    ...(text ? { text } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

export function normaliseJsonPayload(payload: unknown): unknown {
  if (payload == null) return payload;
  if (typeof payload !== "object") {
    return { content: [{ type: "text", text: String(payload) }] };
  }
  const obj = payload as Record<string, any>;
  if (obj.intent || obj.proposedModel) return payload;
  const text = extractProviderResponseText(obj);
  if (text) return { content: [{ type: "text", text }] };
  return payload;
}

export function normaliseProviderStream(
  upstream: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancelled = false;
  let closed = false;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      reader = upstream.getReader();
      const emit = (event: Record<string, unknown>) => {
        if (cancelled || closed) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      const handleEventBlock = (raw: string) => {
        if (!raw.trim()) return;
        const lines = raw.split("\n");
        let eventName = "";
        const dataLines: string[] = [];
        for (const line of lines) {
          if (!line || line.startsWith(":")) continue;
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          let value = colon === -1 ? "" : line.slice(colon + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "event") eventName = value;
          else if (field === "data") dataLines.push(value);
        }
        const data = dataLines.join("\n").trim();
        if (!data && !eventName) return;
        if (data === "[DONE]" || eventName === "message_stop") return;
        let payload: unknown = data;
        if (data) {
          try {
            payload = JSON.parse(data);
          } catch {
            if (eventName === "error") emit({ error: data || "Upstream stream error" });
            else if (!/^\s*[{[]/.test(data)) emit({ text: data });
            return;
          }
        }
        if (eventName === "error") {
          const obj = payload && typeof payload === "object" ? payload as Record<string, any> : null;
          const message = providerError(payload)
            || (typeof obj?.message === "string" ? obj.message : "")
            || (typeof payload === "string" ? payload : "")
            || "Upstream stream error";
          emit({ error: message });
          return;
        }
        const delta = extractProviderDelta(payload);
        if (!delta) return;
        if (delta.error) {
          emit({ error: delta.error });
          return;
        }
        if (delta.text) emit({ text: delta.text });
        if (delta.truncated) emit({ truncated: true });
      };

      try {
        let done = false;
        let buffer = "";
        while (!done) {
          const result = await reader.read();
          done = result.done;
          if (result.value) buffer += decoder.decode(result.value, { stream: !done });
          if (done) buffer += decoder.decode();
          buffer = buffer.replace(/\r\n?/g, "\n");
          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1) {
            handleEventBlock(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            boundary = buffer.indexOf("\n\n");
          }
        }
        handleEventBlock(buffer);
        if (!cancelled && !closed) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          closed = true;
        }
      } catch (err) {
        emit({ error: err instanceof Error ? err.message : "Upstream stream failed" });
        if (!cancelled && !closed) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          closed = true;
        }
      }
    },
    cancel(reason) {
      cancelled = true;
      return reader?.cancel(reason);
    },
  });
}
