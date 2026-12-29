import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AGENTMAIL_CONSENT } from "../../shared/email.ts";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { json, readBody } from "../harness/http.ts";
import { createEmailRoutes } from "../routes/email.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createAgentMailProvider } from "./agentmail.ts";
import { sendMessage } from "./client.ts";
import { createEmailHost } from "./host.ts";
import { createEmailService } from "./service.ts";
import { EMAIL_FILE, MAX_EMAIL_ACCOUNTS, EmailStore } from "./store.ts";

const consent = { provider: "agentmail", domain: "mail.example.test", accept: TEXTING_TERMS, consent: AGENTMAIL_CONSENT };
const permissions = { inbox_read: true, message_read: true, message_update: true, message_send: true, label_spam_read: true,
  label_trash_read: true, label_blocked_read: true, label_unauthenticated_read: true };
const operator = "fixture-operator-key";
const servers: Server[] = [];
const dirs: string[] = [];
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function mockProvider(domain = consent.domain) {
  const inboxes = new Map<string, string>();
  const keys = new Map<string, { api_key_id: string; client_id: string; inbox_id: string; type: string }>();
  const state = { lostKey: false, tamper: "", count: 0 };
  const request = vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.agentmail.to");
    expect(options?.redirect).toBe("error");
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer " + operator);
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    const [, , route, encoded, keyPath, id] = url.pathname.split("/");
    if (route === "domains") {
      expect(options?.method).toBe("GET");
      if (state.tamper === "wildcard" && encoded === consent.domain) return Response.json({}, { status: 404 });
      return Response.json({ domain: encoded, status: state.tamper === "unverified" ? "PENDING" : "VERIFIED",
        inbound_enabled: state.tamper !== "send-only", subdomains_enabled: state.tamper === "wildcard" });
    }
    expect(route).toBe("inboxes");
    if (!encoded) {
      expect(options?.method).toBe("POST");
      expect(Object.keys(body).sort()).toEqual(["client_id", "domain", "username"]);
      const address = body.username + "@" + body.domain;
      if (inboxes.has(body.client_id)) expect(inboxes.get(body.client_id)).toBe(address);
      inboxes.set(body.client_id, address);
      return Response.json({ email: address, inbox_id: address, client_id: state.tamper === "inbox" ? "elsewhere" : body.client_id, aliases: [] });
    }
    const address = decodeURIComponent(encoded);
    expect(keyPath).toBe("api-keys");
    expect([...inboxes.values()]).toContain(address);
    if (options?.method === "POST") {
      expect(body.permissions).toEqual(permissions);
      if (keys.has(body.client_id)) return Response.json({ code: "idempotency_conflict" }, { status: 409 });
      const key = { api_key_id: "key-" + ++state.count, client_id: body.client_id, inbox_id: address, type: "bearer" };
      keys.set(body.client_id, key);
      if (state.lostKey) { state.lostKey = false; throw new Error("simulated lost response"); }
      return Response.json({ ...key, api_key: state.tamper === "operator" ? operator : "fixture-child-" + key.api_key_id,
        ...(state.tamper === "scope" && { inbox_id: "someone-else@example.test" }),
        permissions: { ...permissions, ...(state.tamper === "permissions" && { inbox_delete: true }) } });
    }
    if (options?.method === "GET") {
      return Response.json({ api_keys: [
        { api_key_id: "foreign-key", type: "bearer", client_id: "unrelated", inbox_id: address },
        ...[...keys.values()].filter(key => key.inbox_id === address),
      ] });
    }
    expect(options?.method).toBe("DELETE");
    const match = [...keys.values()].find(key => key.inbox_id === address && key.api_key_id === id);
    expect(match).toBeDefined();
    keys.delete(match!.client_id);
    return new Response(null, { status: 204 });
  });
  return { request, inboxes, keys, state, provider: createAgentMailProvider(operator, domain, request)! };
}

async function fixture(remote = mockProvider(), dir?: string, enabled = true) {
  const dataDir = dir ?? mkdtempSync(join(tmpdir(), "mail-claim-"));
  if (!dir) dirs.push(dataDir);
  const sending = vi.fn(async () => {}), arrival = vi.fn(async () => ({ cursor: { validity: "42", next: 1 } }));
  const service = createEmailService({ dataDir, publicOnly: false, test: { mailbox: async () => ({ messages: 0 }), sending, arrival } });
  const state = { allowed: true, instance: { id: "private-bot" }, auth: { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as RequestAuth };
  const route = createEmailRoutes({ service, addresses: { claimRequest: () => () => {}, agentMail: enabled ? remote.provider : null, permitted: () => state.allowed, instance: () => state.instance,
    webhooks: { list: () => [], currentSecret: () => null, receive: vi.fn() } } });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    void route({ req, res, url, path: url.pathname, method: req.method!, auth: state.auth, json, readBody })
      .catch(() => json(res, 500, { error: "fixture_route_failed" }));
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fixture port");
  const port = address.port;
  async function call(method: string, body?: object, bot = "private-bot") {
    const res = await fetch("http://127.0.0.1:" + port + "/api/email/bot-address/" + bot, {
      method, headers: { "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }),
    });
    const response = await res.text();
    expect(response).not.toContain(operator);
    expect(response).not.toContain("fixture-child-");
    expect(response).not.toContain("startupbot-inbox-");
    return { code: res.status, value: JSON.parse(response) };
  }
  return { state, dataDir, service, call, remote, sending, arrival };
}

it("provisions separate provider addresses once, verifies only their TLS credentials and excludes them from shared mail", async () => {
  const f = await fixture();
  expect((await f.call("GET")).value.managed).toMatchObject({ available: true, known: false, domain: consent.domain });
  expect(f.remote.request).not.toHaveBeenCalled();
  const a = (await f.call("POST", consent)).value.value;
  expect(a).toMatchObject({ allowed: true, sending: true, managed: { connected: true }, routines: [] });
  expect(a.address).toMatch(/^bot-[a-f0-9]{20}@mail\.example\.test$/);
  expect(f.arrival).toHaveBeenCalledWith(expect.objectContaining({ username: a.address, password: "fixture-child-key-1",
    imap: { host: "imap.agentmail.to", port: 993, secure: true } }), expect.any(Function));
  expect(f.sending).toHaveBeenCalledWith({ username: a.address, password: "fixture-child-key-1" }, { host: "smtp.agentmail.to", port: 465, secure: true }, expect.any(Function));
  expect((await f.call("POST", consent)).value.value.address).toBe(a.address);
  expect(f.remote.request).toHaveBeenCalledTimes(3);
  const b = (await f.call("POST", consent, "other-bot")).value.value;
  expect(b.address).not.toBe(a.address);
  expect(f.remote.inboxes.size).toBe(2);
  expect(f.service.store.list()).toEqual([]);
  expect(f.service.store.forBot("third")).toEqual([]);
  expect(f.service.store.forBot("other-bot").map(account => account.address)).toEqual([b.address]);
  expect(f.service.scrub("fixture-child-key-2")).not.toContain("fixture-child-key-2");
  expect(readFileSync(join(f.dataDir, EMAIL_FILE)).includes(Buffer.from("fixture-child-"))).toBe(false);
  const host = createEmailHost({ dataDir: f.dataDir, service: f.service, bot: id => ({ id, name: id }),
    inRoom: () => false, appendMessage: () => {}, markOutside: () => {}, dedicatedAllowed: () => true });
  const cap = { botId: "private-bot", threadId: "thread-a" };
  const listing = await host.handle({ method: "tools/list" }, cap, () => {});
  expect("tools" in listing && listing.tools.some(tool => tool.name === "EMAIL_SAVE_DRAFT")).toBe(false);
  expect(await host.handle({ method: "tools/call", params: { name: "EMAIL_LIST_MAILBOXES", arguments: { account: b.address } } }, cap, () => {})).toMatchObject({ isError: true });
  expect(await host.handle({ method: "tools/call", params: { name: "EMAIL_SAVE_DRAFT", arguments: { text: "a", subject: "draft" } } }, cap, () => {})).toMatchObject({ isError: true });
  const original = f.service.store.dedicated("private-bot")!;
  expect((await f.call("DELETE", { assignment: a.assignment })).code).toBe(200);
  expect(f.service.store.forBot("private-bot")).toEqual([]);
  expect(f.service.store.secretValues()).not.toContain(original.password);
  expect(f.service.store.put(original)).toBe(false);
  expect(f.service.store.assign("other", original, TEXTING_TERMS)).toBe(false);
  expect((await f.call("POST", consent)).value.value.address).toBe(a.address);
  expect(f.service.store.dedicated("private-bot")?.password).not.toBe(original.password);
  expect(f.remote.inboxes.size).toBe(2);
  expect(f.remote.keys.size).toBe(2);
});

it("resumes a lost one-time key after restarting, revoking only the matching orphan", async () => {
  const f = await fixture();
  const shared = { address: "owner@example.test", username: "owner@example.test", password: "fixture-personal",
    imap: { host: "imap.example.test", port: 993, secure: true }, connectedAt: Date.now() };
  f.service.store.put(shared);
  f.remote.state.lostKey = true;
  expect((await f.call("POST", consent)).code).toBe(502);
  expect(f.service.store.dedicated("private-bot")).toBeUndefined();
  expect(f.service.store.forBot("private-bot")).toEqual([]);
  expect(f.service.store.forBot("other-bot")).toEqual([shared]);
  const second = await fixture(f.remote, f.dataDir);
  expect((await second.call("POST", consent)).code).toBe(200);
  expect(f.remote.inboxes.size).toBe(1);
  expect(f.remote.keys.size).toBe(1);
  expect(f.remote.request.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => String(url).split("/").at(-1))).toEqual(["key-1"]);
});

it("refuses unconfigured, stale and unauthorized claims without provider traffic", async () => {
  expect(createAgentMailProvider(undefined)).toBeUndefined();
  expect(createAgentMailProvider(operator)?.domain).toBe("agentmail.to");
  expect(createAgentMailProvider(operator, "agentmail.to/redirect")).toBeUndefined();
  const disabled = await fixture(mockProvider(), undefined, false);
  expect((await disabled.call("GET")).value.managed.available).toBe(false);
  expect((await disabled.call("POST", consent)).code).toBe(503);
  expect(disabled.remote.request).not.toHaveBeenCalled();
  const f = await fixture();
  for (const fields of [{ consent: null }, { accept: "old" }, { consent: true }, { apiKey: operator }]) {
    expect((await f.call("POST", { ...consent, ...fields })).code).toBe(400);
  }
  expect((await f.call("POST", { ...consent, domain: "wrong.example" })).code).toBe(409);
  for (const auth of [{ desktopOwner: undefined }, { trust: "service" as const }, { companionDevice: "phone" }, { scopes: [] }]) {
    f.state.auth = { kind: "loopback", desktopOwner: true, scopes: ["admin"], ...auth };
    expect((await f.call("POST", consent)).code).toBe(403);
  }
  f.state.auth = { kind: "loopback", desktopOwner: true, scopes: ["admin"] };
  f.state.allowed = false;
  expect((await f.call("POST", consent)).code).toBe(403);
  f.state.allowed = true;
  for (let i = 0; i < MAX_EMAIL_ACCOUNTS; i++) f.service.store.reserveManaged("held-" + i, consent.domain, TEXTING_TERMS, AGENTMAIL_CONSENT);
  expect((await f.call("POST", consent)).code).toBe(409);
  expect(f.remote.request).not.toHaveBeenCalled();
});

it.each(["inbox", "scope", "permissions", "operator"])("rejects a provider response with the wrong %s", async tamper => {
  const f = await fixture();
  f.remote.state.tamper = tamper;
  expect((await f.call("POST", consent)).code).toBe(502);
  expect(f.arrival).not.toHaveBeenCalled();
  expect(f.sending).not.toHaveBeenCalled();
  expect(f.service.store.forBot("private-bot")).toEqual([]);
});

it.each(["unverified", "send-only"])("checks a custom domain is verified and can receive mail before provisioning (%s)", async tamper => {
  const f = await fixture();
  f.remote.state.tamper = tamper;
  expect((await f.call("POST", consent)).code).toBe(502);
  expect(f.remote.inboxes.size).toBe(0);
  expect(f.remote.keys.size).toBe(0);
});

it("accepts custom subdomains covered by the operator's verified receiving domain", async () => {
  const f = await fixture();
  f.remote.state.tamper = "wildcard";
  expect((await f.call("POST", consent)).code).toBe(200);
  expect(f.remote.request.mock.calls.slice(0, 2).map(([url]) => new URL(String(url)).pathname)).toEqual(["/v0/domains/mail.example.test", "/v0/domains/example.test"]);
});

it("uses the shared provider domain without provisioning a domain or a subscription, and enforces SMTP limits before opening a socket", async () => {
  const f = await fixture(mockProvider("agentmail.to"));
  const answer = await f.call("POST", { ...consent, domain: "agentmail.to" });
  expect(answer.code).toBe(200);
  expect(f.remote.request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    "/v0/inboxes", "/v0/inboxes/" + encodeURIComponent(answer.value.value.address) + "/api-keys",
  ]);
  const account = f.service.store.dedicated("private-bot")!, guard = vi.fn(async () => { throw new Error("No live SMTP"); });
  const input = { to: Array.from({ length: 51 }, (_, i) => "recipient-" + i + "@example.test"), text: "test", subject: "test" };
  await expect(sendMessage(account, guard, input)).rejects.toThrow("50 recipients");
  await expect(sendMessage(account, guard, { ...input, to: ["recipient@example.test"], files: [
    { filename: "test.bin", contentType: "application/octet-stream", content: Buffer.alloc(7_600_000) },
  ] })).rejects.toThrow("10 MB");
  expect(guard).not.toHaveBeenCalled();
});

it.each(["domain", "inbox"])("rejects a new quarantine during AgentMail %s verification before requesting any keys", async phase => {
  const f = await fixture();
  const normal = f.remote.request.getMockImplementation()!;
  const started = gate(), finish = gate();
  if (phase === "inbox") f.remote.request.mockImplementationOnce(normal);
  f.remote.request.mockImplementationOnce(async (...args) => {
    const response = await normal(...args);
    started.resolve();
    await finish.promise;
    return response;
  });
  const connecting = f.call("POST", consent);
  await started.promise;
  f.service.store.quarantine("private-bot");
  const revision = f.service.store.disconnectedRevision("private-bot");
  finish.resolve();
  expect((await connecting).code).toBe(502);
  expect(f.remote.keys.size).toBe(0);
  expect(f.arrival).not.toHaveBeenCalled();
  expect(f.service.store.disconnectedRevision("private-bot")).toBe(revision);
  expect(f.service.store.dedicated("private-bot")).toBeUndefined();
});

it.each([["IMAP", "replacement"], ["SMTP", "replacement"], ["IMAP", "quarantine"], ["SMTP", "quarantine"]])(
  "preserves the reservation but rejects AgentMail credentials after %s meets a same-ID %s", async (phase, change) => {
    const f = await fixture();
    const finish = gate(), started = gate();
    const assign = vi.spyOn(f.service.store, "assign");
    if (phase === "IMAP") f.arrival.mockImplementationOnce(async () => { started.resolve(); await finish.promise; return { cursor: { validity: "42", next: 1 } }; });
    else f.sending.mockImplementationOnce(async () => { started.resolve(); await finish.promise; });
    const connecting = f.call("POST", consent);
    await started.promise;
    const original = f.service.store.disconnectedRevision("private-bot");
    expect(original).toBeDefined();
    if (change === "replacement") f.state.instance = { ...f.state.instance };
    else f.service.store.quarantine("private-bot");
    const revision = f.service.store.disconnectedRevision("private-bot");
    if (change === "quarantine") expect(revision).not.toBe(original);
    else expect(revision).toBe(original);
    finish.resolve();
    expect((await connecting).code).toBe(change === "replacement" ? 409 : 502);
    expect(assign).not.toHaveBeenCalled();
    if (phase === "IMAP") expect(f.sending).not.toHaveBeenCalled();
    const persisted = new EmailStore(f.dataDir);
    expect(persisted.disconnectedRevision("private-bot")).toBe(revision);
    expect(persisted.managed("private-bot")).toBeDefined();
    expect(persisted.dedicated("private-bot")).toBeUndefined();
    expect(persisted.secretValues()).toEqual([]);
  });

it("does not sign in to SMTP or attach a mailbox if the bot is deleted while IMAP is pending", async () => {
  const f = await fixture();
  const finish = gate(), started = gate();
  f.arrival.mockImplementationOnce(async () => { started.resolve(); await finish.promise; return { cursor: { validity: "42", next: 1 } }; });
  const connecting = f.call("POST", consent);
  await started.promise;
  f.service.store.forget("private-bot");
  finish.resolve();
  expect((await connecting).code).toBe(502);
  expect(f.sending).not.toHaveBeenCalled();
  expect(f.service.store.managed("private-bot")).toBeUndefined();
  expect(f.service.store.dedicated("private-bot")).toBeUndefined();
});

it("serializes double claims and a disconnect wins before credentials can be issued", async () => {
  const f = await fixture();
  const normal = f.remote.request.getMockImplementation()!;
  const { promise, resolve } = gate();
  const started = gate();
  f.remote.request.mockImplementationOnce(async (...args) => { started.resolve(); await promise; return normal(...args); });
  const ongoing = f.call("POST", consent);
  await started.promise;
  expect((await f.call("POST", consent)).code).toBe(409);
  expect((await f.call("DELETE")).code).toBe(200);
  resolve();
  expect((await ongoing).code).toBe(409);
  expect(f.remote.keys.size).toBe(0);
  expect(f.service.store.forBot("private-bot")).toEqual([]);
  expect(f.sending).not.toHaveBeenCalled();
});
