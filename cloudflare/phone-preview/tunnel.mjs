import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { createPreviewBridge } from "./connector.mjs";
import { allowed, EVENTS, MAX_BODY, MAX_OPEN, PAIR, validBearer } from "./policy.mjs";

const batchType = "application/vnd.startupbot.events+json";
const maxBytes = 8 * 1024 * 1024;
const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff", "content-type": "application/json" };

function finish(res, status, body = "{}", type = "application/json") {
  if (!res.destroyed && !res.writableEnded) res.writeHead(status, { ...headers, "content-type": type }).end(body);
}

function batchReader(done) {
  const decoder = new StringDecoder("utf8");
  const frames = [];
  let text = "", bytes = 2, timer;
  function flush() {
    clearTimeout(timer);
    done(frames.length ? 200 : 504, "[" + frames.join(",") + "]", batchType);
  }
  timer = setTimeout(flush, 12000);
  return {
    stop: () => clearTimeout(timer),
    push(chunk) {
      text += decoder.write(chunk);
      if (Buffer.byteLength(text) > maxBytes) return done(502);
      let match;
      while ((match = /\r?\n\r?\n/.exec(text))) {
        const data = text.slice(0, match.index).split(/\r?\n/).filter(s => s.startsWith("data:"))
          .map(s => s.slice(5).trimStart()).join("\n");
        text = text.slice(match.index + match[0].length);
        if (!data) continue;
        let value;
        try { value = JSON.parse(data); } catch { return done(502); }
        if (!value || typeof value.kind !== "string" || (frames.length === 0) !== (value.kind === "hello")) return done(502);
        if (bytes + Buffer.byteLength(data) + 1 > maxBytes) return frames.length > 1 ? flush() : done(502);
        frames.push(data);
        bytes += Buffer.byteLength(data) + 1;
        if (frames.length === 48) return flush();
        if (frames.length === 2 || (frames.length === 1 && !value.resumed)) {
          clearTimeout(timer);
          timer = setTimeout(flush, 100);
        }
      }
    },
  };
}

// Loopback only. The tunnel owns HTTPS. No control-plane API, general-purpose origin or app secrets.
export function createTunnelPreview() {
  const pending = new Map();
  let bridge, host, stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const entry of pending.values()) entry.end(503);
    bridge?.stop();
    server.close();
    server.closeAllConnections();
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    if (stopped || !bridge || pending.size >= MAX_OPEN) return finish(res, 503);
    const path = req.url, method = req.method;
    if (req.headers.host !== host || req.headers.origin !== undefined || req.headers.cookie !== undefined
        || req.headers.upgrade || !allowed(method, path)) return finish(res, 403);
    const route = path.split("?")[0];
    const auth = req.headers.authorization;
    if (route !== PAIR && route !== "/api/health" && !validBearer(auth)) return finish(res, 401);
    const events = route === EVENTS;
    if (events && req.headers["x-startupbot-event-batches"] !== "1") return finish(res, 406);
    if (method === "POST" && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) return finish(res, 415);
    const id = randomUUID();
    let size = 0, status, reader;
    const response = [];
    const timer = setTimeout(() => end(504), 18000);
    function end(code, body, type) {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      reader?.stop();
      bridge.receive({ id, cancel: true });
      finish(res, code, body, type);
    }
    function deliver(frame) {
      if (frame.failure) return end(502);
      if (frame.status) {
        status = frame.status;
        if (status < 200 || status >= 600 || (status >= 300 && status < 400)) return end(502);
        if (events && status === 200) reader = batchReader(end);
      }
      if (frame.chunk) {
        const bytes = Buffer.from(frame.chunk, "base64");
        if (reader) return reader.push(bytes);
        size += bytes.length;
        if (size > maxBytes) return end(502);
        response.push(bytes);
      }
      if (frame.end) {
        if (reader || !status) return end(503);
        end(status, Buffer.concat(response));
      }
    }
    pending.set(id, { end, deliver });
    res.once("close", () => end(503));
    try {
      const chunks = [];
      let count = 0;
      for await (const piece of req) {
        count += piece.length;
        if (count > MAX_BODY || method !== "POST") return end(413);
        chunks.push(piece);
      }
      if (!pending.has(id)) return;
      bridge.receive({ id, method, target: events ? withScreensOff(path) : path, auth, body: Buffer.concat(chunks).toString("utf8") });
    } catch { end(400); }
  });
  server.maxConnections = 32;
  return {
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve(server.address().port));
      });
    },
    activate(options) {
      if (stopped || bridge || !server.listening) throw Error("Inactive preview");
      const url = new URL(options.origin);
      if (url.protocol !== "https:" || url.origin !== options.origin) throw Error("HTTPS required");
      host = url.host;
      bridge = createPreviewBridge(options, frame => pending.get(frame.id)?.deliver(frame), stop);
    },
    stop,
  };
}

function withScreensOff(path) {
  const query = new URLSearchParams(path.split("?")[1]);
  const since = query.get("since");
  return EVENTS + "?screens=off" + (since ? "&since=" + encodeURIComponent(since) : "");
}
