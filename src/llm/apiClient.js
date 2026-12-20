import { getAccessToken } from "../db/auth.js";
import { LLM_RESPONSE_FORMATS, LLM_TASKS, buildLlmRequest } from "./contracts.js";

const DEFAULT_MODEL = "claude-sonnet-4-6";
export const NARRATIVE_TIMEOUT_MS = 150_000;
const EMPTY_RESPONSE_ERROR = "The AI returned an empty response - please try again.";

function getProxyUrl() {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  if (supabaseUrl) return `${supabaseUrl.replace(/\/$/, "")}/functions/v1/llm-proxy`;
  return "/functions/v1/llm-proxy";
}

function parseJsonSafely(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function providerErrorFromPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (payload.type === "error" || payload.type === "response.failed" || payload.response?.status === "failed") {
    const err = payload.error || payload.response?.error;
    if (typeof err === "string") return err;
    if (err && typeof err.message === "string") return err.message;
    if (typeof payload.message === "string") return payload.message;
    return "The AI service reported an error.";
  }
  const err = payload.error;
  if (err) {
    if (typeof err === "string") return err;
    if (typeof err.message === "string") return err.message;
    try { return JSON.stringify(err); } catch { return "The AI service reported an error."; }
  }
  return null;
}

function providerStopInfo(payload) {
  if (!payload || typeof payload !== "object") return { stopReason: null, truncated: false };
  let stopReason = null;
  if (typeof payload.delta?.stop_reason === "string") stopReason = payload.delta.stop_reason;
  else if (typeof payload.message?.stop_reason === "string") stopReason = payload.message.stop_reason;
  else if (typeof payload.stop_reason === "string") stopReason = payload.stop_reason;
  else {
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
    if (choice && typeof choice.finish_reason === "string") stopReason = choice.finish_reason;
    const candidate = Array.isArray(payload.candidates) ? payload.candidates[0] : null;
    if (!stopReason && candidate && typeof candidate.finishReason === "string") stopReason = candidate.finishReason;
  }
  let truncated = false;
  if (stopReason && /max_tokens|max_output_tokens|length/i.test(stopReason)) truncated = true;
  if (payload.type === "response.incomplete" || payload.response?.status === "incomplete") truncated = true;
  return { stopReason, truncated };
}

// Extracts text from every provider's streaming and non-streaming payload
// shapes (Anthropic, OpenAI chat/responses, Zen/Google, legacy completions,
// and the canonical stream produced by llm-proxy's normaliser).
export function extractProviderText(payload) {
  if (payload == null) return "";
  if (typeof payload === "string") return payload;
  if (typeof payload !== "object") return "";

  // OpenAI Responses streaming events and canonical proxy deltas.
  if (typeof payload.delta === "string") return payload.delta;
  // Anthropic content_block_delta.
  if (typeof payload.delta?.text === "string") return payload.delta.text;
  // Anthropic content_block_start.
  if (typeof payload.content_block?.text === "string") return payload.content_block.text;

  // OpenAI chat completions (stream delta or non-stream message).
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  let text = "";
  for (const choice of choices) {
    const content = choice?.delta?.content ?? choice?.message?.content ?? choice?.text;
    if (typeof content === "string") text += content;
    else if (Array.isArray(content)) {
      text += content.map(part => (typeof part?.text === "string" ? part.text : "")).join("");
    }
  }
  if (text) return text;

  // OpenAI Responses non-streaming payloads.
  if (typeof payload.output_text === "string") return payload.output_text;
  if (Array.isArray(payload.output)) {
    text = payload.output.map(item => {
      if (Array.isArray(item?.content)) {
        return item.content.map(part => (typeof part?.text === "string" ? part.text : "")).join("");
      }
      return typeof item?.text === "string" ? item.text : "";
    }).join("");
    if (text) return text;
  }

  // Google Gemini / Zen Google payloads.
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts;
    if (Array.isArray(parts)) {
      text += parts.map(part => (typeof part?.text === "string" ? part.text : "")).join("");
    } else if (typeof candidate?.text === "string") {
      text += candidate.text;
    }
  }
  if (text) return text;

  // Anthropic non-streaming content arrays, and string content on other APIs.
  if (Array.isArray(payload.content)) {
    text = payload.content.map(part => (typeof part?.text === "string" ? part.text : "")).join("");
    if (text) return text;
  }
  if (typeof payload.content === "string") return payload.content;
  if (typeof payload.completion === "string") return payload.completion;
  if (typeof payload.text === "string") return payload.text;
  return "";
}

function looksLikeSse(text) {
  return /(^|\n)\s*(?:data|event|id|retry):/.test(text) || /(^|\n)\s*:/.test(text);
}

function parseSseEvent(rawEvent) {
  const lines = rawEvent.split("\n");
  let event = "";
  const dataLines = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") dataLines.push(value);
  }
  return { event, data: dataLines.join("\n") };
}

// Incremental SSE parser: chunks can split at any byte, including inside an
// event, inside a multi-byte character, or between \r and \n. Text is buffered
// until a blank line completes an event; flush() handles a final event that
// arrived without a trailing blank line.
function createSseParser(onEvent) {
  let buffer = "";
  const dispatch = (rawEvent) => {
    if (!rawEvent.trim()) return;
    const parsed = parseSseEvent(rawEvent);
    if (!parsed.event && !parsed.data) return;
    onEvent(parsed);
  };
  return {
    feed(chunk) {
      buffer = (buffer + chunk).replace(/\r\n?/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        dispatch(rawEvent);
        boundary = buffer.indexOf("\n\n");
      }
    },
    flush() {
      buffer = buffer.replace(/\r\n?/g, "\n");
      if (buffer.trim()) dispatch(buffer);
      buffer = "";
    },
  };
}

function readSseText(text, handleEvent) {
  const parser = createSseParser(handleEvent);
  parser.feed(text);
  parser.flush();
}

// Reads a narrative response body and returns the reassembled text plus stop
// metadata. Handles SSE (incrementally buffered), non-SSE JSON, and plain text.
async function readResponseText(response, { onToken } = {}) {
  let accumulated = "";
  let stopReason = null;
  let truncated = false;
  const emit = (token) => {
    if (!token) return;
    accumulated += token;
    onToken?.(token);
  };
  const handleEvent = ({ event, data }) => {
    const trimmed = (data || "").trim();
    if (event === "error") {
      const parsed = parseJsonSafely(trimmed);
      const message = parsed && typeof parsed === "object"
        ? (providerErrorFromPayload(parsed) || parsed.message)
        : trimmed;
      throw new Error(message || "The AI service reported an error.");
    }
    if (!trimmed) return;
    if (trimmed === "[DONE]") return;
    const parsed = parseJsonSafely(trimmed);
    if (parsed && typeof parsed === "object") {
      const err = providerErrorFromPayload(parsed);
      if (err) throw new Error(err);
      const stop = providerStopInfo(parsed);
      if (stop.stopReason) stopReason = stop.stopReason;
      if (stop.truncated) truncated = true;
      emit(extractProviderText(parsed));
    } else if (typeof parsed === "string") {
      emit(parsed);
    } else if (!/^\s*[{[]/.test(trimmed)) {
      // Plain-text SSE data line (some gateways emit raw text chunks).
      emit(trimmed);
    }
  };

  const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();

  if (contentType.includes("application/json")) {
    const raw = await response.text();
    if (!raw.trim()) throw new Error(EMPTY_RESPONSE_ERROR);
    const payload = parseJsonSafely(raw);
    if (payload && typeof payload === "object") {
      const err = providerErrorFromPayload(payload);
      if (err) throw new Error(err);
      emit(extractProviderText(payload));
    } else if (!/^\s*[{[]/.test(raw)) {
      emit(raw);
    }
    if (!accumulated) throw new Error(EMPTY_RESPONSE_ERROR);
    return { text: accumulated, truncated, stopReason };
  }

  if (!response.body?.getReader) {
    const raw = await response.text();
    if (!raw.trim()) throw new Error(EMPTY_RESPONSE_ERROR);
    if (looksLikeSse(raw)) {
      readSseText(raw, handleEvent);
    } else {
      const payload = parseJsonSafely(raw);
      if (payload && typeof payload === "object") {
        const err = providerErrorFromPayload(payload);
        if (err) throw new Error(err);
        emit(extractProviderText(payload));
      } else if (/^\s*[{[]/.test(raw)) {
        throw new Error("The AI returned an incomplete response - please try again.");
      } else {
        emit(raw);
      }
    }
    if (!accumulated) throw new Error(EMPTY_RESPONSE_ERROR);
    return { text: accumulated, truncated, stopReason };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(handleEvent);
  let done = false;
  try {
    while (!done) {
      const result = await reader.read();
      done = result.done;
      if (result.value) parser.feed(decoder.decode(result.value, { stream: !done }));
      if (done) {
        parser.feed(decoder.decode());
        break;
      }
    }
    parser.flush();
  } finally {
    if (!done) {
      try { await reader.cancel(); } catch { /* ignore */ }
    }
  }
  if (!accumulated) throw new Error(EMPTY_RESPONSE_ERROR);
  return { text: accumulated, truncated, stopReason };
}

export async function streamNarrative(prompt, {
  onToken,
  onComplete,
  onError,
  signal,
  timeoutMs = NARRATIVE_TIMEOUT_MS,
} = {}) {
  const timeout = new AbortController();
  const timeoutId = setTimeout(() => timeout.abort(), timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  let notifiedError = false;
  const notifyError = (err) => {
    if (notifiedError) return;
    notifiedError = true;
    onError?.(err);
  };
  try {
    const accessToken = await getAccessToken();
    const response = await fetch(getProxyUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(buildLlmRequest({
        kind: prompt.kind,
        messages: prompt.messages,
        maxTokens: prompt.max_tokens || prompt.maxTokens || 450,
        stream: true,
        responseFormat: "text",
      })),
      signal: combinedSignal,
    });

    if (!response.ok) {
      let detail = "";
      try { detail = await response.text(); } catch { /* best-effort error-message enrichment */ }
      throw new Error(`LLM proxy returned ${response.status}${detail ? `: ${detail}` : ""}`);
    }

    const result = await readResponseText(response, { onToken });
    onComplete?.(result);
  } catch (error) {
    if (error?.name === "AbortError") {
      if (timeout.signal.aborted) notifyError(new Error("The AI took too long - please try again."));
      return;
    }
    notifyError(error);
  } finally {
    clearTimeout(timeoutId);
  }
}

export function tryExtractJson(raw) {
  // Strategy 1: code fences (```json ... ```) - try every match until one parses
  const fenceRe = /```(?:json)?\s*\n?([\s\S]*?)\n?```/gi;
  let m;
  while ((m = fenceRe.exec(raw)) !== null) {
    try { return JSON.parse(m[1]); } catch { /* try next fence segment */ }
  }

  // Strategy 2: <json> tags anywhere
  const tagged = raw.match(/<json>\s*([\s\S]*?)<\/json>/i);
  if (tagged) return JSON.parse(tagged[1]);

  // Strategy 3: extract JSON object/array by finding balanced braces from the first { or [
  const firstBrace = raw.indexOf("{");
  const firstBracket = raw.indexOf("[");
  let start = -1;
  if (firstBrace >= 0 && (firstBracket < 0 || firstBrace < firstBracket)) start = firstBrace;
  else if (firstBracket >= 0) start = firstBracket;

  if (start >= 0) {
    const openChar = raw[start];
    const closeChar = openChar === "{" ? "}" : "]";
    let depth = 0;
    let lastValidEnd = -1;
    let inString = false;
    for (let i = start; i < raw.length; i++) {
      const ch = raw[i];
      // Toggle string state only on unescaped quotes
      if (ch === '"' && (i === start || raw[i - 1] !== '\\')) inString = !inString;
      if (inString) continue;
      if (ch === openChar) depth++;
      else if (ch === closeChar) {
        depth--;
        if (depth >= 0) {
          const candidate = raw.slice(start, i + 1);
          try { JSON.parse(candidate); lastValidEnd = i + 1; } catch { /* deeper parse needed */ }
        }
      }
    }
    if (lastValidEnd > start) {
      const complete = raw.slice(start, lastValidEnd);
      try { return JSON.parse(complete); } catch { /* fall through */ }
    }
  }

  // Strategy 4: brute force - try raw text as-is
  return JSON.parse(raw);
}

function parseModelBuilderJson(text) {
  const raw = String(text || "").trim();
  if (!raw) {
    throw new Error("AI returned empty response — please try again.");
  }
  try {
    return tryExtractJson(raw);
  } catch (error) {
    // A response with no { or [ anywhere was never an attempted JSON payload -
    // most often the model drifted into a plain-text clarifying question despite
    // the system prompt requiring the JSON envelope. Treat it as an implicit
    // "clarify" rather than surfacing a "broken JSON" error for text that was
    // never JSON to begin with; a genuinely truncated/malformed model (which
    // does contain a brace) still falls through to the error below.
    if (!raw.includes("{") && !raw.includes("[")) {
      return { intent: "clarify", questions: raw, summary: null, proposedModel: null, explanation: null, suggestions: null };
    }
    const friendly = new Error("AI returned incomplete or invalid model JSON. Please ask it to produce a smaller model proposal, or answer one more clarifying question first.");
    friendly.cause = error;
    friendly.rawResponse = raw;
    throw friendly;
  }
}

export async function streamModelBuilder(systemPrompt, messages = [], { onToken, onComplete, onError, signal } = {}) {
  const accessToken = await getAccessToken();
  const requestMessages = [
    { role: "system", content: systemPrompt },
    ...messages,
  ];

  const MAX_ATTEMPTS = 2;
  let lastError;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const timeout = new AbortController();
    const timeoutId = setTimeout(() => timeout.abort(), 60_000);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeout.signal])
      : timeout.signal;

    try {
      const response = await fetch(getProxyUrl(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(buildLlmRequest({
          kind: LLM_TASKS.MODEL_BUILDER,
          messages: requestMessages,
          maxTokens: 8000,
          stream: true,
          responseFormat: LLM_RESPONSE_FORMATS.JSON,
        })),
        signal: combinedSignal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        let detail = "";
        try { detail = await response.text(); } catch { /* best-effort error-message enrichment */ }
        const err = new Error(`LLM proxy returned ${response.status}${detail ? `: ${detail}` : ""}`);
        err.rawResponse = detail;
        throw err;
      }

      if (!response.body?.getReader) {
        const text = await response.text();
        const parsed = parseModelBuilderJson(text);
        onComplete?.(parsed);
        return parsed;
      }

      const { text: buffer } = await readResponseText(response, { onToken });
      const parsed = parseModelBuilderJson(buffer);
      onComplete?.(parsed);
      return parsed;
    } catch (error) {
      clearTimeout(timeoutId);
      if (error?.name === "AbortError") {
        if (timeout.signal.aborted) {
          const err = new Error("The model builder took too long — please try again.");
          onError?.(err);
        }
        return null;
      }
      lastError = error;
      // Retry once on parse failure; surface the error only after all attempts exhausted
      if (attempt < MAX_ATTEMPTS - 1) continue;
      onError?.(lastError);
      return null;
    }
  }
  return null;
}

function extractJsonText(payload) {
  if (!payload) return "";
  if (typeof payload === "string") return payload;
  if (payload.intent || payload.proposedModel || payload.questions) return JSON.stringify(payload);
  return extractProviderText(payload);
}

// Non-streaming: nothing arrives until the whole response is done, so the
// timeout has to cover the full generation. 150s matches the edge function's
// own idle limit - 60s was too short once platform_config's buildModel can
// route these requests to a slower, stronger model.
export const MODEL_BUILDER_TIMEOUT_MS = 150_000;

export async function callModelBuilder(systemPrompt, messages = [], onComplete, onError, { signal } = {}) {
  const timeout = new AbortController();
  const timeoutId = setTimeout(() => timeout.abort(), MODEL_BUILDER_TIMEOUT_MS);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeout.signal])
    : timeout.signal;

  try {
    const accessToken = await getAccessToken();
    const requestMessages = [
      { role: "system", content: systemPrompt },
      ...messages,
    ];

    const response = await fetch(getProxyUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(buildLlmRequest({
        kind: LLM_TASKS.MODEL_BUILDER,
        messages: requestMessages,
        maxTokens: 8000,
        stream: false,
        responseFormat: LLM_RESPONSE_FORMATS.JSON,
      })),
      signal: combinedSignal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      let detail = "";
      try { detail = await response.text(); } catch { /* best-effort error-message enrichment */ }
      throw new Error(`LLM proxy returned ${response.status}${detail ? `: ${detail}` : ""}`);
    }

    const payload = await response.json();
    const text = extractJsonText(payload);
    const parsed = typeof payload === "object" && payload.intent ? payload : parseModelBuilderJson(text);
    onComplete?.(parsed);
    return parsed;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error?.name === "AbortError") {
      if (timeout.signal.aborted) {
        const err = new Error("The model builder took too long — please try again.");
        onError?.(err);
      }
      return null;
    }
    onError?.(error);
    return null;
  }
}

export async function callLLMOnce(prompt, { signal, timeoutMs = NARRATIVE_TIMEOUT_MS } = {}) {
  const timeout = new AbortController();
  const timeoutId = setTimeout(() => timeout.abort(), timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  try {
    const accessToken = await getAccessToken();
    const response = await fetch(getProxyUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(buildLlmRequest({
        kind: prompt.kind,
        messages: prompt.messages,
        maxTokens: prompt.maxTokens || prompt.max_tokens || 800,
        stream: false,
        responseFormat: "text",
      })),
      signal: combinedSignal,
    });
    if (!response.ok) {
      let detail = "";
      try { const err = await response.json(); detail = err?.error?.message || err?.message || ""; } catch { /* best-effort error-message enrichment */ }
      throw new Error(`LLM proxy returned ${response.status}${detail ? `: ${detail}` : ""}`);
    }
    const payload = await response.json();
    if (payload && typeof payload === "object") {
      const err = providerErrorFromPayload(payload);
      if (err) throw new Error(err);
      return extractProviderText(payload);
    }
    return payload == null ? "" : String(payload);
  } catch (error) {
    if (error?.name === "AbortError" && timeout.signal.aborted) {
      throw new Error("The AI took too long - please try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export { DEFAULT_MODEL };
