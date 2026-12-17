import { createHash, timingSafeEqual } from "node:crypto";
import { request } from "node:http";
import WebSocket from "ws";
import { validCompanionOriginTarget } from "../../electron/companion-origin-gateway.mjs";
import { allowed, MAX_BODY, MAX_OPEN, PAIR, validBearer, validHostSecret, validQR } from "./policy.mjs";

const hash = value => createHash("sha256").update(value).digest();

export function connectPreview({ origin, key, target, invite, stopAt, stillAllowed }) {
  const url = new URL(origin);
  if (!validHostSecret(key) || origin !== url.origin || url.protocol !== "https:") throw Error("Invalid preview");
  const bridge = createPreviewBridge({ origin, target, invite, stopAt, stillAllowed }, message => {
    if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 1024 * 1024) return bridge.stop();
    ws.send(JSON.stringify(message));
  }, () => { if (ws.readyState < WebSocket.CLOSING) ws.terminate(); });
  const ws = new WebSocket("wss://" + url.host + "/connect", {
    headers: { authorization: "Bearer " + key }, followRedirects: false, handshakeTimeout: 10000,
    maxPayload: 160000, perMessageDeflate: false,
  });
  ws.on("error", bridge.stop);
  ws.on("close", bridge.stop);
  ws.on("message", raw => {
    try { bridge.receive(JSON.parse(raw.toString())); } catch { bridge.stop(); }
  });
  return { ws, stop: bridge.stop };
}

export function createPreviewBridge({ origin, target, invite, stopAt, stillAllowed }, deliver, onStop) {
  const url = new URL(origin);
  if (origin !== url.origin || url.protocol !== "https:" || !validCompanionOriginTarget(target)
    || !validQR(invite) || typeof stillAllowed !== "function"
    || !Number.isSafeInteger(stopAt) || stopAt <= Date.now() || stopAt - Date.now() > 1800000) throw Error("Invalid preview");
  const { socketPath } = target;
  const pending = new Map();
  const expected = hash(invite);
  let device = null;
  let pairing = false;
  if (stillAllowed() !== true) throw Error("Access denied");
  let stopped = false;
  const active = () => {
    try { return !stopped && Date.now() < stopAt && stillAllowed() === true; } catch { return false; }
  };
  const monitor = setInterval(() => { if (!active()) stop(); }, 500);
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(monitor);
    for (const req of pending.values()) req.destroy();
    pending.clear();
    device = null;
    onStop();
  }
  function send(message) {
    if (!active()) return stop();
    deliver(message);
  }
  function receive(frame) {
    if (!active()) return stop();
    const { id, method, target: path, auth, body } = frame || {};
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return stop();
    if (frame.cancel) { pending.get(id)?.destroy(); return; }
    if (pending.has(id)) return stop();
    const reject = status => { send({ id, status, chunk: "e30=" }); send({ id, end: true }); };
    if (pending.size >= MAX_OPEN || !allowed(method, path) || typeof body !== "string"
      || Buffer.byteLength(body) > MAX_BODY || (method === "GET" && body)) return reject(403);
    const pair = path === PAIR;
    let payload = body;
    const headers = { accept: path.split("?")[0] === "/api/events" ? "text/event-stream" : "application/json" };
    if (pair) {
      let claim;
      try { claim = JSON.parse(body); } catch { return reject(400); }
      if (device || pairing || !validQR(claim?.credential) || !timingSafeEqual(hash(claim.credential), expected)
        || typeof claim.deviceName !== "string") return reject(401);
      payload = JSON.stringify({ credential: claim.credential, deviceName: claim.deviceName.slice(0, 80), pairRequestId: claim.pairRequestId });
      pairing = true;
    } else if (path.split("?")[0] !== "/api/health") {
      if (!device || !validBearer(auth) || !timingSafeEqual(hash(auth), device)) return reject(401);
      headers.authorization = auth;
    }
    if (method === "POST") headers["content-type"] = "application/json";
    // No network destination, cookie, arbitrary header or admin route can be supplied by the Worker.
    const req = request({ socketPath, method, path, headers, agent: false, timeout: 90000 });
    pending.set(id, req);
    let complete = false;
    req.on("timeout", () => req.destroy());
    req.on("error", () => req.destroy());
    req.on("close", () => {
      if (pair) pairing = false;
      pending.delete(id);
      if (!complete && !stopped) send({ id, failure: true });
    });
    req.on("response", res => {
      const status = res.statusCode;
      const buffered = pair || path.split("?")[0] === "/api/companion/endpoints";
      if (!buffered) send({ id, status });
      let bytes = 0;
      const chunks = [];
      res.on("error", () => req.destroy());
      res.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > (buffered ? MAX_BODY : 16 * 1024 * 1024)) return req.destroy();
        if (buffered) chunks.push(chunk);
        else send({ id, chunk: chunk.toString("base64") });
      });
      res.on("end", () => {
        if (buffered) {
          let result;
          try { result = JSON.parse(Buffer.concat(chunks)); } catch { return req.destroy(); }
          if (status >= 200 && status < 300) {
            if (!result || typeof result !== "object" || result.e2e) return req.destroy();
            if (pair) {
              if (!validBearer("Bearer " + result.token)) return req.destroy();
              device = hash("Bearer " + result.token);
            }
            result.hosts = [url.hostname];
            result.endpoints = [{ url: origin, kind: "hosted", priority: 0 }];
          }
          send({ id, status, chunk: Buffer.from(JSON.stringify(result)).toString("base64") });
        }
        complete = true;
        send({ id, end: true });
      });
    });
    req.end(payload);
  }
  return { receive, stop };
}
