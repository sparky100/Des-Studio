// Local fake llm-proxy for E2E-AI-STREAM. Streams canonical SSE bytes in small
// delayed chunks so the browser exercises fragmented network delivery without
// calling any real LLM provider.
import http from "node:http";
import { Buffer } from "node:buffer";

export async function startFakeLlmProxy({ responses = [], resolve = null, chunkSize = 3, chunkDelayMs = 4 } = {}) {
  if (!resolve && !responses.length) throw new Error("startFakeLlmProxy requires responses or resolve");
  const requests = [];
  let responseIndex = 0;
  let postIndex = 0;

  const server = http.createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const response = resolve
        ? resolve(body, postIndex)
        : responses[Math.min(responseIndex, responses.length - 1)];
      postIndex += 1;
      responseIndex += 1;
      const raw = typeof response === "string" ? response : response.raw;
      const status = typeof response === "object" && response.status ? response.status : 200;
      if (status !== 200) {
        res.writeHead(status, { ...cors, "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: raw || "Fake proxy error" } }));
        return;
      }
      const bytes = Buffer.from(String(raw), "utf8");
      const size = (typeof response === "object" && response.chunkSize) || chunkSize;
      const delay = (typeof response === "object" && response.chunkDelayMs) || chunkDelayMs;
      res.writeHead(200, {
        ...cors,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      });
      res.flushHeaders?.();
      let offset = 0;
      const pump = () => {
        if (offset >= bytes.length) {
          res.end();
          return;
        }
        const next = bytes.subarray(offset, offset + size);
        offset += size;
        res.write(next);
        setTimeout(pump, delay);
      };
      pump();
    });
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    get postRequests() {
      return requests.filter(request => request.method === "POST");
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
