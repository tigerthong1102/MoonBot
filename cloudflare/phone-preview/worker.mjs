import { DurableObject } from "cloudflare:workers";
import { allowed, EVENTS, MAX_BODY, MAX_OPEN, PAIR, refuse, validBearer, validHostSecret, validQR } from "./policy.mjs";

async function requestBody(request) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0, text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.length;
    if (length > MAX_BODY) { void reader.cancel(); throw Error(); }
    text += decoder.decode(value, { stream: true });
  }
}

export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    const lease = Number(env.STOP_AT) - Date.now();
    if (u.origin !== env.PUBLIC_ORIGIN || u.protocol !== "https:"
      || request.headers.has("Origin") || request.headers.has("Cookie")
      || !(lease > 0 && lease <= 1800000) || !validHostSecret(env.CONNECTOR_KEY)) return refuse(403);
    if (u.pathname === "/connect") {
      const supplied = request.headers.get("Authorization");
      const bytes = new TextEncoder();
      if (u.search || request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
        || !supplied?.startsWith("Bearer ") || !validHostSecret(supplied.slice(7))
        || !crypto.subtle.timingSafeEqual(bytes.encode(supplied.slice(7)), bytes.encode(env.CONNECTOR_KEY))) return refuse(403);
    } else {
      if (!allowed(request.method, u.pathname + u.search) || request.headers.has("Upgrade")) return refuse(404);
      if (u.pathname !== PAIR && u.pathname !== "/api/health" && !validBearer(request.headers.get("Authorization"))) return refuse(401);
    }
    return env.HOST.getByName("single-test-host").fetch(request);
  },
};

export class PreviewHost extends DurableObject {
  pending = new Map();
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/connect") {
      if (this.ctx.getWebSockets().length) return refuse(409);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    const [socket] = this.ctx.getWebSockets();
    if (!socket || this.pending.size >= MAX_OPEN) return refuse(503);
    let body = "";
    if (request.method === "POST") {
      try {
        body = await requestBody(request);
        const parsed = JSON.parse(body);
        if (url.pathname === PAIR && !validQR(parsed.credential)) return refuse(401);
      } catch { return refuse(400); }
    }
    if (Date.now() >= Number(this.env.STOP_AT) || this.pending.size >= MAX_OPEN || request.signal.aborted || socket.readyState !== 1) return refuse(503);
    const id = crypto.randomUUID();
    return new Promise(resolve => {
      const cancel = () => this.finish(id, 504, true);
      const entry = { socket, resolve, cancel, request, stream: null, timer: setTimeout(cancel, Math.min(15000, Number(this.env.STOP_AT) - Date.now())) };
      this.pending.set(id, entry);
      request.signal.addEventListener("abort", cancel, { once: true });
      try {
        socket.send(JSON.stringify({ id, method: request.method, target: url.pathname + url.search,
          auth: request.headers.get("Authorization"), body }));
      } catch { this.finish(id, 503); }
    });
  }
  finish(id, error, cancel = false) {
    const item = this.pending.get(id);
    if (!item) return;
    this.pending.delete(id);
    clearTimeout(item.timer);
    item.request.signal.removeEventListener("abort", item.cancel);
    if (cancel) try { item.socket.send(JSON.stringify({ id, cancel: true })); } catch {}
    if (!item.stream) item.resolve(refuse(error || 502));
    else if (item.stream.desiredSize !== null) {
      try {
        if (error && new URL(item.request.url).pathname !== EVENTS) item.stream.error(Error("Connection ended"));
        else item.stream.close();
      } catch { /* The phone may already have closed its reader. */ }
    }
  }
  webSocketMessage(socket, data) {
    let frame;
    try { frame = JSON.parse(data); } catch { socket.close(1002); return; }
    const item = this.pending.get(frame?.id);
    if (!item || socket !== item.socket) return;
    const { id } = frame;
    if (frame.failure) return this.finish(id, 502);
    if (frame.end) return this.finish(id);
    clearTimeout(item.timer);
    const remaining = Number(this.env.STOP_AT) - Date.now();
    if (remaining <= 0) return this.finish(id, 503, true);
    item.timer = setTimeout(item.cancel, Math.min(remaining, 90000));
    if (!item.stream) {
      const status = frame.status;
      if (!Number.isInteger(status) || status < 200 || status > 599 || (status >= 300 && status < 400)) return this.finish(id, 502, true);
      const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff",
        "content-type": status === 200 && new URL(item.request.url).pathname === EVENTS ? "text/event-stream" : "application/json" };
      if (status === 204 || status === 205) {
        item.resolve(new Response(null, { status, headers }));
        this.finish(id);
        return;
      }
      const stream = new ReadableStream({
        start(ctrl) { item.stream = ctrl; },
        cancel: item.cancel,
      }, new ByteLengthQueuingStrategy({ highWaterMark: 512 * 1024 }));
      item.resolve(new Response(stream, { status, headers }));
    }
    if (frame.chunk) {
      if (item.stream.desiredSize <= 0) return this.finish(id, 503, true);
      try { item.stream.enqueue(Uint8Array.from(atob(frame.chunk), c => c.charCodeAt(0))); }
      catch { this.finish(id, 502, true); }
    }
  }
  webSocketClose(socket) {
    for (const [id, item] of this.pending) if (item.socket === socket) this.finish(id, 503);
  }
  webSocketError(socket) { this.webSocketClose(socket); }
}
