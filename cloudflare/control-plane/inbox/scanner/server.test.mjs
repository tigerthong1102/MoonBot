import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { test as nodeTest } from "node:test";
import { createScanner } from "./server.mjs";

// The scanner bridge requires a Unix socket.
const test = process.platform === "win32" ? nodeTest.skip : nodeTest;

async function fixture(t) {
  const dir = await mkdtemp("/tmp/inbox-av-");
  const path = dir + "/engine.sock";
  const token = randomUUID();
  const state = { requests: 0, version: "ClamAV 1.5/42/" + new Date().toString(), verdict: "stream: OK" };
  const engine = createServer(socket => {
    state.requests++;
    let data = Buffer.alloc(0);
    socket.on("data", bytes => {
      data = Buffer.concat([data, bytes]);
      if (data.equals(Buffer.from("zVERSION\0"))) return socket.end(state.version + "\0");
      if (data.length < 10) return;
      assert.equal(data.subarray(0, 10).toString(), "zINSTREAM\0");
      let n = 10;
      const chunks = [];
      while (data.length >= n + 4) {
        const length = data.readUInt32BE(n);
        n += 4;
        if (length === 0) {
          state.body = Buffer.concat(chunks).toString();
          return socket.end(state.verdict + "\0");
        }
        if (data.length < n + length) return;
        chunks.push(data.subarray(n, n + length));
        n += length;
      }
    });
  });
  const server = createScanner({ INBOX_SCAN_TOKEN: token, CLAMD_SOCKET: path });
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    engine.close();
    await rm(dir, { recursive: true, force: true });
  });
  engine.listen(path);
  await once(engine, "listening");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/scan";
  const id = randomUUID();
  async function send(overrides = {}) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token, "x-scan-id": id, "x-scan-size": "5",
        "content-type": "application/octet-stream", ...overrides,
      },
      body: "hello",
    });
    if (response.ok || response.status === 422) assert.equal(response.headers.get("x-scan-id"), id);
    assert.equal(await response.text(), "");
    return response.status;
  }
  return { state, send };
}

test("checks credentials, request identity and length before opening the socket", async t => {
  const { state, send } = await fixture(t);
  assert.equal(await send({ authorization: "Bearer " + randomUUID() }), 401);
  assert.equal(await send({ "x-scan-id": "missing" }), 400);
  assert.equal(await send({ "x-scan-size": "100000001" }), 400);
  assert.equal(await send({ "content-encoding": "gzip" }), 400);
  assert.equal(state.requests, 0);
});

test("only a complete, fresh scan can return a clean verdict", async t => {
  const { state, send } = await fixture(t);
  assert.equal(await send(), 204);
  assert.equal(state.body, "hello");
  state.verdict = "stream: test signature FOUND";
  assert.equal(await send(), 422);
  state.verdict = "stream: unexpected ERROR";
  assert.equal(await send(), 503);
  state.verdict = "stream: OK";
  assert.equal(await send({ "x-scan-size": "6" }), 503);
  state.version = "ClamAV 1.5/42/" + new Date(Date.now() - 5 * 86400000).toString();
  assert.equal(await send(), 503);
  state.version = "unknown";
  assert.equal(await send(), 503);
});
