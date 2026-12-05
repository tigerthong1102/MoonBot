import { request as httpRequest } from "node:http";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTestTls } from "./testing/test-tls.ts";
import { MAX_WEBHOOK_BODY_BYTES } from "./webhook-ingress.ts";
import { createZaloInbox } from "./zalo-inbox.ts";
import { openZaloPrivateDatabase } from "./zalo-private-database.ts";
import { createZaloWebhookPilot } from "./zalo-webhook.ts";
import { manageZaloWebhook, startZaloWebhookHost } from "./zalo-webhook-host.ts";

const accountId = "fixture-bot";
const origin = "https://zalo-fixture.example.com";
const providerToken = "123:fixture";
let home: string;
let host: Awaited<ReturnType<typeof startZaloWebhookHost>> | undefined;

beforeEach(() => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT", "1");
  home = mkdtempSync(join(tmpdir(), "zalo-host-"));
});

afterEach(async () => {
  await host?.close();
  host = undefined;
  rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function providerFixture(options: {
  initialUrl?: string; loseResponse?: boolean; verified?: boolean; emptyStatus?: number;
  onSet?: (url: string, secret: string) => Promise<boolean>;
  onTest?: () => Response | void;
} = {}) {
  let url = options.initialUrl ?? "";
  const calls: string[] = [];
  const request: typeof fetch = async (destination, init) => {
    const method = String(destination).split("/").at(-1)!;
    calls.push(method);
    expect(destination).toBe(`https://bot-api.zaloplatforms.com/bot${providerToken}/${method}`);
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    switch (method) {
      case "getMe": return Response.json({ ok: true, result: { id: accountId } });
      case "getWebhookInfo":
        if (!url && options.emptyStatus !== undefined) {
          return Response.json({ ok: false, error_code: 404, description: "Not Found" }, { status: options.emptyStatus });
        }
        return Response.json({ ok: true, result: { url } });
      case "setWebhook": {
        const payload = JSON.parse(String(init?.body));
        expect(payload.url).toMatch(/^https:\/\/zalo-fixture\.example\.com\/hooks\/zalo-official\/[A-Za-z0-9_-]{24}$/);
        expect(payload.secret_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        url = payload.url;
        if (options.loseResponse) throw new Error("provider saved URL before disconnecting");
        const ok = await options.onSet?.(url, payload.secret_token) ?? options.verified ?? true;
        return Response.json({ ok: true, result: { url, verification: { url, ok } } });
      }
      case "testWebhook": return options.onTest?.() ?? Response.json({ ok: true, result: { url, ok: options.verified ?? true } });
      default: throw new Error("Unexpected provider method");
    }
  };
  const run = (action: "configure" | "check", overrides = {}) =>
    manageZaloWebhook({ action, home, accountId, token: providerToken, origin, request, ...overrides });
  return { calls, run };
}

it("keeps a provisioned endpoint after an uncertain save and never resends setWebhook", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const vendor = providerFixture({ loseResponse: true });
  await expect(vendor.run("configure")).resolves.toBe("configuration-unknown");
  await expect(vendor.run("configure")).resolves.toBe("remote-webhook-exists");
  await expect(vendor.run("check")).resolves.toBe("provider-reachable");
  expect(vendor.calls).toEqual(["getMe", "getWebhookInfo", "setWebhook", "getMe", "getWebhookInfo", "getMe", "getWebhookInfo", "testWebhook"]);
});

it("does not replace an existing remote URL or test an unrelated registration", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const vendor = providerFixture({ initialUrl: "https://unrelated.example.com/hooks" });
  await expect(vendor.run("configure")).resolves.toBe("remote-webhook-exists");
  await expect(vendor.run("check")).resolves.toBe("endpoint-missing");
  const db = openZaloPrivateDatabase(home, "inbox.sqlite");
  try { createZaloWebhookPilot(db).register(accountId); }
  finally { db.close(); }
  await expect(vendor.run("check")).resolves.toBe("remote-webhook-mismatch");
  expect(vendor.calls).toEqual(["getMe", "getWebhookInfo", "getMe", "getWebhookInfo", "getMe", "getWebhookInfo"]);
});

it("distinguishes the Zalo API response from callback verification", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const vendor = providerFixture({ verified: false });
  await expect(vendor.run("configure")).resolves.toBe("webhook-unverified");
  await expect(vendor.run("check")).resolves.toBe("webhook-unverified");
});

it("does not report a reachable endpoint when it was revoked during the provider check", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const db = openZaloPrivateDatabase(home, "inbox.sqlite");
  try {
    const pilot = createZaloWebhookPilot(db);
    const vendor = providerFixture({ onTest: () => { pilot.remove(pilot.inspect(accountId)!.endpoint); } });
    await expect(vendor.run("configure")).resolves.toBe("provider-reachable");
    await expect(vendor.run("check")).resolves.toBe("endpoint-changed");
  } finally { db.close(); }
});

it("reports vendor test quota exhaustion without treating it as a callback failure", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const vendor = providerFixture({ onTest: () => Response.json({ ok: false, error_code: 426 }) });
  await expect(vendor.run("configure")).resolves.toBe("provider-reachable");
  await expect(vendor.run("check")).rejects.toMatchObject({ code: "rate-limited" });
});

it("refuses an unexpected bot and an invalid public origin before registering anything", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const vendor = providerFixture();
  for (const invalid of ["http://example.com", "https://localhost", "https://127.0.0.1", "https://bot.local",
    "https://[::1]", "https://name@zalo-fixture.example.com", origin + "/path", origin + "?a"]) {
    await expect(vendor.run("configure", { origin: invalid })).rejects.toThrow("invalid-public-origin");
  }
  expect(vendor.calls).toEqual([]);
  await expect(vendor.run("configure", { accountId: "another" })).rejects.toThrow("identity-mismatch");
  expect(vendor.calls).toEqual(["getMe"]);
});

it("treats ambiguous provider and infrastructure errors as unknown rather than an empty registration", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  for (const emptyStatus of [200, 404, 502]) {
    const vendor = providerFixture({ emptyStatus });
    await expect(vendor.run("configure")).rejects.toThrow();
    expect(vendor.calls).toEqual(["getMe", "getWebhookInfo"]);
  }
});

it("requires opt-in before creating a database or opening the listener", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "0");
  await expect(startZaloWebhookHost(home, 0, vi.fn())).rejects.toThrow("pilot-disabled");
  const vendor = providerFixture();
  await expect(vendor.run("configure")).rejects.toThrow("pilot-disabled");
  expect(vendor.calls).toEqual([]);
  expect(statSync(join(home, ".startupbot-qualification"), { throwIfNoEntry: false })).toBeUndefined();
});

it("creates a private database shared with Settings and refuses non-Zalo paths", async () => {
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const base = `http://127.0.0.1:${host.port}`;
  const folder = join(home, ".startupbot-qualification", "zalo-official");
  if (process.platform !== "win32") {
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, "inbox.sqlite")).mode & 0o777).toBe(0o600);
  }
  expect(await (await fetch(base + "/health")).json()).toEqual({ ready: true });
  for (const path of ["/api/zalo-official/pairing", "/hooks/wh_fixture", "/health?test=1"]) {
    expect((await fetch(base + path)).status).toBe(404);
  }
  const db = openZaloPrivateDatabase(home, "inbox.sqlite");
  try {
    expect(db.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(1_000);
    const bot = createZaloWebhookPilot(db).register(accountId);
    const headers = { "x-bot-api-secret-token": bot.secret, "content-type": "application/json" };
    const oversize = " ".repeat(MAX_WEBHOOK_BODY_BYTES + 1);
    expect((await fetch(base + bot.path, { method: "POST", headers, body: oversize })).status).toBe(413);
    const stream = new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(oversize)); controller.close(); } });
    const request: RequestInit & { duplex: "half" } = { method: "POST", headers, body: stream, duplex: "half" };
    expect((await fetch(base + bot.path, request)).status).toBe(413);
    expect((await fetch(base + bot.path, { method: "POST", body: oversize })).status).toBe(403);
  } finally { db.close(); }
});

it("purges expired retained text at startup without waiting for a delivery or Settings", async () => {
  const db = openZaloPrivateDatabase(home, "inbox.sqlite", true);
  try {
    const oldTime = Date.now() - 2 * 86_400_000;
    const inbox = createZaloInbox(db, () => oldTime + 2);
    const grant = createZaloInbox(db, () => oldTime).enroll({
      adapter: "official", accountId, conversationType: "direct", conversationId: "direct", senderId: "sender", retentionDays: 1,
    });
    expect(inbox.accept({
      adapter: "official", accountId, conversationType: "direct", conversationId: "direct", senderId: "sender",
      messageId: "expired", timestamp: oldTime + 1, text: "expired text", direction: "incoming",
    }, grant)).toBe("persisted");
    host = await startZaloWebhookHost(home, 0, vi.fn());
    expect(db.prepare("SELECT COUNT(*) AS count FROM zalo_events WHERE grantId=?").get(grant)?.count).toBe(0);
  } finally { db.close(); }
});

it("receives scoped text through a TLS proxy and reads it back after restart", async context => {
  const tls = makeTestTls(home);
  if (!tls) return context.skip("OpenSSL is required to generate the loopback certificate");
  host = await startZaloWebhookHost(home, 0, vi.fn());
  const db = openZaloPrivateDatabase(home, "inbox.sqlite");
  const pilot = createZaloWebhookPilot(db);
  const proxy = createHttpsServer({ key: tls.key, cert: tls.cert }, (incoming, outgoing) => {
    if (incoming.method !== "POST" || !incoming.url?.startsWith("/hooks/zalo-official/")) { outgoing.writeHead(404).end(); return; }
    const upstream = httpRequest({ hostname: "127.0.0.1", port: host!.port, method: "POST", path: incoming.url, headers: incoming.headers },
      response => { outgoing.writeHead(response.statusCode!, response.headers); response.pipe(outgoing); });
    upstream.on("error", () => outgoing.writeHead(502).end());
    incoming.pipe(upstream);
  });
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const proxyAddress = proxy.address();
  if (typeof proxyAddress !== "object" || !proxyAddress) throw new Error("Missing proxy address");
  const post = (path: string, secret: string, payload: object) => new Promise<number | undefined>((resolve, reject) => {
    const req = httpsRequest({ hostname: "127.0.0.1", port: proxyAddress.port, ca: tls.cert, path, method: "POST",
      headers: { "content-type": "application/json", "x-bot-api-secret-token": secret } }, res => {
      res.resume();
      res.once("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
  try {
    let callback = { path: "", secret: "" };
    const vendor = providerFixture({ onSet: async (url, secret) => {
      callback = { path: new URL(url).pathname, secret };
      return await post(callback.path, secret, { event_name: "fixture.verify" }) === 204;
    } });
    await expect(vendor.run("configure")).resolves.toBe("provider-reachable");
    const endpoint = pilot.inspect(accountId)!.endpoint;
    const deliver = (text: string, messageId: string, date: number, secret = callback.secret) => post(callback.path, secret, {
      event_name: "message.text.received", message: { message_id: messageId, date,
        from: { id: "person", is_bot: false }, chat: { id: "private-chat", chat_type: "PRIVATE" }, text },
    });
    const challenge = pilot.invite(endpoint);
    expect(await deliver("/pair " + challenge.code, "challenge", Date.now(), "wrong")).toBe(403);
    expect(await deliver("/pair " + challenge.code, "challenge", Date.now())).toBe(204);
    const grant = pilot.approve(endpoint, pilot.candidate(endpoint)!, 1);
    const inputTime = Date.now() + 10;
    const text = "Anh cần đối soát công nợ gấp.";
    expect(await deliver(text, "receipt-1", inputTime)).toBe(204);
    expect(createZaloInbox(db).read(grant).map(event => event.text)).toEqual([text]);
    await host.close();
    host = await startZaloWebhookHost(home, 0, vi.fn());
    expect(await deliver(text, "receipt-1", inputTime)).toBe(204);
    expect(createZaloInbox(db).read(grant).map(event => event.text)).toEqual([text]);
    expect(pilot.remove(endpoint)).toBe(1);
    expect(await deliver(text, "receipt-2", inputTime)).toBe(403);
    expect(createZaloInbox(db).read(grant)).toEqual([]);
  } finally {
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    db.close();
  }
});
