import { Socket } from "node:net";
import { createServer, request, IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { SessionRegistry } from "../sessions.ts";
import { sessionLifetime } from "./session-lifetime.ts";
import { readBody } from "./http.ts";

it("cuts a revoked stream without touching a second device and denies a delayed write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "live-channel-"));
  const sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
  const watch = sessionLifetime(sessions);
  const issue = () => sessions.issue({ label: "Phone", scopes: ["client"] });
  const a = issue(), b = issue();
  let allow = true;
  let writes = 0;
  const server = createServer(async (req, res) => {
    const record = sessions.authenticate(req.headers.authorization);
    if (!record) { res.writeHead(401).end(); return; }
    watch(req, res, record, () => allow);
    if (req.method === "POST") {
      res.writeProcessing();
      try { await readBody(req); writes++; res.end(); }
      catch { res.writeHead(403).end(); }
    } else res.write("open");
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("missing address");
    const url = "http://127.0.0.1:" + address.port;
    const open = (authorization: string) => fetch(url, { headers: { authorization } });
    const upload = async (authorization: string, change: () => void) => {
      const req = request(url, { method: "POST", headers: { authorization } });
      const reply = once(req, "response");
      req.write("{");
      await once(req, "information");
      change();
      req.end("}");
      const [response] = await reply;
      response.resume();
      return response.statusCode;
    };
    const first = (await open(a.token)).body!.getReader();
    const second = (await open(b.token)).body!.getReader();
    await first.read();
    expect(await upload(a.token, () => sessions.revoke(a.session.id))).toBe(403);
    await expect(first.read()).rejects.toThrow();
    expect((await open(a.token)).status).toBe(401);
    expect((await second.read()).done).toBe(false);
    await second.cancel();
    expect(await upload(b.token, () => { allow = false; })).toBe(403);
    expect(writes).toBe(0);
    allow = true;
    expect(await upload(b.token, () => {})).toBe(200);
    expect(writes).toBe(1);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps a renewed response until its new deadline", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-renew-"));
  vi.useFakeTimers();
  try {
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json"), now: () => Date.now() });
    const record = sessions.authenticate(sessions.issue({ label: "Phone", scopes: ["client"] }).token)!;
    const req = new IncomingMessage(new Socket());
    req.method = "GET";
    const res = new ServerResponse(req);
    const destroy = vi.spyOn(res, "destroy");
    sessionLifetime(sessions)(req, res, record, () => true);
    const original = record.expiresAt;
    vi.advanceTimersByTime(original - Date.now() - 1000);
    expect(sessions.renew(record.id)).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(record.expiresAt - Date.now());
    expect(destroy).toHaveBeenCalledTimes(1);
    res.emit("close");
  } finally {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("only accepts a spent invitation on the consuming request before its original deadline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pair-consume-"));
  const sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
  const watch = sessionLifetime(sessions);
  const consuming = new IncomingMessage(new Socket());
  const other = new IncomingMessage(new Socket());
  const record = sessions.authenticate(sessions.issue({ label: "Once", scopes: ["client"] }).token)!;
  const consumed = (req: IncomingMessage, id: string) => req === consuming && id === record.id;
  const read = (req: IncomingMessage, expiry = record.expiresAt) => {
    req.method = "POST";
    watch(req, new ServerResponse(req), { ...record, expiresAt: expiry }, () => false, consumed);
    const input = readBody(req);
    req.push(Buffer.from("{}"));
    req.push(null);
    return input;
  };
  try {
    const original = read(consuming);
    const replay = read(other);
    sessions.revoke(record.id);
    await expect(original).resolves.toEqual({});
    await expect(replay).rejects.toMatchObject({ status: 401 });
    const expired = new IncomingMessage(new Socket());
    expired.method = "POST";
    watch(expired, new ServerResponse(expired), { ...record, expiresAt: Date.now() - 1 }, () => false, () => true);
    const input = readBody(expired);
    expired.push(Buffer.from("{}"));
    expired.push(null);
    await expect(input).rejects.toMatchObject({ status: 401 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
