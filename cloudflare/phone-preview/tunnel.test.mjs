import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { rmSync } from "node:fs";
import { createCompanionOriginEndpoint } from "../../electron/companion-origin-gateway.mjs";
import { createTunnelPreview } from "./tunnel.mjs";

const random = () => randomBytes(32).toString("base64url");

test("one HTTPS phone can read work and resume bounded events over the private fixture", { timeout: 10000 }, async t => {
  const target = createCompanionOriginEndpoint();
  const invite = "omb_pair_" + random(), token = "omb_" + random();
  const origin = "https://qa.example";
  const tunnel = createTunnelPreview();
  let reads = 0, revoked = false;
  const companion = createServer(async (req, res) => {
    if (req.url === "/api/pair") {
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.equal(JSON.parse(body).credential, invite);
      return res.writeHead(201).end(JSON.stringify({ token, hosts: ["local"] }));
    }
    assert.equal(req.headers.authorization, "Bearer " + token);
    if (revoked) return res.writeHead(401).end("{}");
    if (req.url.startsWith("/api/events")) {
      assert.equal(req.url, "/api/events?screens=off&since=fixture%3A1");
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": keepalive\n\ndata: {\"kind\":\"hello\",\"cursor\":\"fixture:80\",\"resumed\":true}\r\n\r\n");
      for (let seq = 2; seq <= 80; seq++) res.write('data: ' + JSON.stringify({ kind: "config", seq }) + "\n\n");
      return;
    }
    if (req.url.endsWith("/read")) reads++;
    res.end("{}");
  });
  t.after(() => {
    tunnel.stop();
    companion.closeAllConnections();
    companion.close();
    if (target.directory) rmSync(target.directory, { recursive: true, force: true });
  });
  companion.listen(target.socketPath);
  await once(companion, "listening");
  const port = await tunnel.listen();
  tunnel.activate({ origin, target, invite, stopAt: Date.now() + 15000, stillAllowed: () => true });
  function send(path, body, extra) {
    return new Promise((resolve, reject) => {
      const headers = { host: "qa.example", authorization: "Bearer " + token, "content-type": "application/json", ...extra };
      const req = request({ host: "127.0.0.1", port, path, headers, method: body ? "POST" : "GET" }, res => {
        let data = "";
        res.on("data", chunk => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(data) }));
      });
      req.on("error", reject);
      req.end(body && JSON.stringify(body));
    });
  }
  const claim = { credential: invite, deviceName: "Phone" };
  const paired = await send("/api/pair", claim);
  assert.equal(paired.status, 201);
  assert.deepEqual(paired.data.hosts, ["qa.example"]);
  assert.equal((await send("/api/pair", claim)).status, 401);
  assert.equal((await send("/api/instances")).status, 200);
  assert.equal((await send("/api/routines")).status, 200);
  assert.equal((await send("/api/bots/one/read", { threadId: "one" })).status, 200);
  assert.equal(reads, 1);
  assert.equal((await send("/api/routines", {})).status, 403);
  assert.equal((await send("/api/events")).status, 406);
  const batch = await send("/api/events?since=fixture:1", null, { "x-startupbot-event-batches": "1" });
  assert.equal(batch.status, 200);
  assert.equal(batch.headers["cache-control"], "no-store");
  assert.equal(batch.headers["content-type"], "application/vnd.startupbot.events+json");
  assert.equal(batch.data.length, 48);
  assert.equal(batch.data.at(-1).seq, 48);
  revoked = true;
  assert.equal((await send("/api/bots")).status, 401);
});
