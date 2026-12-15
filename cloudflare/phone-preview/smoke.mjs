import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { connectPreview } from "./connector.mjs";
import { openPhonePreview } from "./pairing.mjs";
import { allowed } from "./policy.mjs";

const origin = "https://127.0.0.1:18492";
const secret = "L".repeat(43);
const random = () => randomBytes(32).toString("base64url");

test("rejects unsafe routes and insecure pairing", async () => {
  for (const path of ["/api/config", "/api/auth/pairing", "/api/keys/test", "/api/bots/me/messages?admin",
    "//other/api/pair", "/api/bots/../messages", "/api/bots/me/messages\r\n", "/api/bots/me/cloud-desktop/join"]) {
    assert.equal(allowed("POST", path), false);
  }
  await assert.rejects(openPhonePreview({ origin: "http://127.0.0.1" }), /HTTPS/);
  assert.throws(() => connectPreview({ origin, target: { socketPath: "/tmp/other.sock" } }));
});

test("real Worker and WebSocket, disposable origin, one phone, live changes and shutdown", {timeout: 20000}, async () => {
  const dir = mkdtempSync("/tmp/omb-companion-origin-");
  const target = { socketPath: join(dir, "origin.sock"), pid: process.pid };
  const invite = "omb_pair_" + random();
  const token = "omb_" + random();
  let calls = 0, permitted = true, feed;
  const host = createServer(async (req, res) => {
    calls++;
    assert.equal(req.headers.cookie, undefined);
    if (req.url === "/api/pair") {
      let text = "";
      for await (const chunk of req) text += chunk;
      assert.deepEqual(JSON.parse(text), { credential: invite, deviceName: "Phone" });
      res.writeHead(201).end(JSON.stringify({ token, hosts: ["192.168.1.2"], endpoints: [] }));
    } else {
      assert.equal(req.headers.authorization, "Bearer " + token);
      if (req.url === "/api/events") {
        feed = res;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: first\n\n");
      } else res.end('{"bots":[{}]}');
    }
  });
  host.listen(target.socketPath);
  await once(host, "listening");
  const send = (path, key, body, extra = {}) => fetch(origin + path, { method: body ? "POST" : "GET",
    headers: { ...(key ? { authorization: "Bearer " + key } : {}), ...extra },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  const opts = { target, invite, origin, key: secret, stopAt: Date.now() + 15000, stillAllowed: () => permitted };
  let bridge;
  try {
    assert.equal((await send("/api/health")).status, 503);
    const rejected = connectPreview({ ...opts, key: random() });
    await once(rejected.ws, "close").catch(() => {});
    assert.equal((await send("/api/health")).status, 503);
    bridge = connectPreview(opts);
    await once(bridge.ws, "open");
    assert.equal((await send("/api/bots")).status, 401);
    assert.equal((await send("/api/pair", null, {code: "012345"})).status, 401);
    assert.equal((await send("/api/pair", null, {credential: "omb_pair_" + random(), deviceName: "Phone"})).status, 401);
    assert.equal((await send("/api/auth/pairing", token, {})).status, 404);
    assert.equal((await send("/api/bots", token, null, { origin: "https://example.com" })).status, 403);
    assert.equal(calls, 0);
    const claim = { credential: invite, deviceName: "Phone", replacesToken: "unrelated" };
    const results = await Promise.all([send("/api/pair", null, claim), send("/api/pair", null, claim)]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 401]);
    const paired = await results.find(r => r.ok).json();
    assert.deepEqual(paired.hosts, ["127.0.0.1"]);
    assert.equal(paired.endpoints[0].kind, "hosted");
    assert.equal((await send("/api/bots", "omb_" + random())).status, 401);
    assert.equal(calls, 1);
    assert.equal((await (await send("/api/bots", token)).json()).bots.length, 1);
    const events = await send("/api/events", token);
    const reader = events.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /first/);
    feed.write("data: next\n\n");
    assert.match(new TextDecoder().decode((await reader.read()).value), /next/);
    permitted = false;
    assert.equal((await reader.read()).done, true);
    assert.equal((await send("/api/bots", token)).status, 503);
  } finally {
    bridge?.stop();
    host.closeAllConnections();
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
