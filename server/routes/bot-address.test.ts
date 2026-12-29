import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { EmailError, type nextInboxArrival, type testSending } from "../email/client.ts";
import { createEmailService } from "../email/service.ts";
import { createEmailHost } from "../email/host.ts";
import { EmailStore } from "../email/store.ts";
import type { RoutineEmailDeliveries } from "../routine-email-deliveries.ts";
import { WebhookManager } from "../webhooks.ts";
import { WorkspaceBackupMaintenance } from "../workspace-backup-maintenance.ts";
import { createEmailRoutes } from "./email.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "mail-address-"));
  dirs.push(dataDir);
  const mailbox = vi.fn(async () => ({ messages: 0 }));
  const sending = vi.fn<typeof testSending>(async () => {});
  const service = createEmailService({ dataDir, publicOnly: false,
    discover: { fetchText: async () => null, mx: async () => [], srv: async () => [], cname: async () => [], reverse: async () => [] },
    test: { mailbox, sending } });
  const bot = { id: "b1", name: "Mai" }, other = { id: "b2", name: "Other" };
  const read = vi.fn(async () => [{ path: "INBOX" }]);
  const access = { personal: true, allowed: true, deliveryId: "", instance: bot as typeof bot | null };
  const host = createEmailHost({ dataDir, service, bot: id => id === bot.id ? bot : other, markOutside: () => {}, inRoom: () => false,
    dedicatedAllowed: () => access.personal, appAllowed: () => access.allowed,
    reportRun: () => access.deliveryId ? { id: "fixture-run", deliveryId: access.deliveryId, deliveries: {} as RoutineEmailDeliveries } : null,
    appendMessage: () => {}, run: { listMailboxes: read } });
  const enqueue = vi.fn((_run: { prompt: string; deliveryId: string }) => ({ id: "fixture-run" }));
  const webhooks = new WebhookManager({ file: join(dataDir, "hooks.json"), botState: () => "ready", enqueue });
  const hook = webhooks.create({ botId: bot.id, name: "Mail", prompt: "Review new mail", enabled: true, eventTypes: ["email.received"] }).webhook;
  const recent = vi.fn<typeof nextInboxArrival>(async (_account, _guard, cursor) => cursor?.next === 12
    ? { cursor: { validity: "55", next: 13 }, uid: 12 } : { cursor: cursor ?? { validity: "55", next: 12 } });
  const maintenance = new WorkspaceBackupMaintenance();
  const route = createEmailRoutes({ service, addresses: { claimRequest: () => maintenance.request(),
    nextArrival: recent, instance: id => id === bot.id ? access.instance : null, permitted: () => host.canUse(bot), webhooks } });
  async function call(method: string, data: object = {}, owner = true, bodyReady?: Promise<void>) {
    const path = "/api/email/bot-address/b1", req = new IncomingMessage(new Socket()), res = new ServerResponse(req);
    req.headers["content-type"] = "application/json";
    let status = 0, result: any;
    const copy = structuredClone(data);
    await route({ path, method, req, res, url: new URL(path, "http://fixture"), auth: { kind: "loopback", scopes: ["admin"], desktopOwner: owner ? true : undefined },
      readBody: async () => { if (bodyReady) await bodyReady; return copy; }, json: (_, code, body) => { status = code; result = body; } });
    if (owner && method === "POST") expect(copy).toEqual({});
    return { status, result };
  }
  const fields = { address: "mai@mail.example", password: "fixture-password", accept: TEXTING_TERMS };
  const approval = async () => {
    const { assignment, routines } = (await call("GET")).result;
    const option = routines.find((r: { id: string }) => r.id === hook.id);
    return { assignment, routine: hook.id, revision: option.revision };
  };
  const arm = async () => call("PUT", await approval());
  const disconnect = async () => call("DELETE", { assignment: (await call("GET")).result.assignment });
  return { dataDir, service, bot, other, host, access, enqueue, hook, webhooks, recent, call, fields, read, arm, approval, disconnect, mailbox, sending, maintenance };
}
it("keeps a dedicated address out of shared lists, exports, other bots and arbitrary account overrides", async () => {
  const f = fixture();
  expect((await f.call("POST", f.fields, false)).status).toBe(403);
  expect((await f.call("POST", { ...f.fields, accept: undefined })).status).toBe(400);
  expect((await f.call("POST", { ...f.fields, accept: "old-revision" })).status).toBe(400);
  expect(f.mailbox).not.toHaveBeenCalled();
  expect((await f.call("POST", f.fields)).result).toMatchObject({ ok: true, value: { address: f.fields.address } });
  expect(f.service.store.list()).toHaveLength(0);
  expect(JSON.stringify(f.service.status())).not.toContain(f.fields.address);
  expect((await f.service.connect(f.fields)).ok).toBe(false);
  expect(f.service.scrub(f.fields.password)).not.toContain(f.fields.password);
  expect(f.host.prompt(f.bot)).toContain(f.fields.address);
  expect(f.host.prompt(f.other)).not.toContain(f.fields.address);
  expect(new EmailStore(f.dataDir).dedicated(f.bot.id)?.address).toBe(f.fields.address);
  const invoke = (botId: string) => f.host.handle({ method: "tools/call", params: { name: "EMAIL_LIST_MAILBOXES", arguments: { account: f.fields.address } } },
    { botId, threadId: "t1" }, () => {});
  expect(await invoke(f.other.id)).toMatchObject({ isError: true });
  expect(f.read).not.toHaveBeenCalled();
  await invoke(f.bot.id);
  expect(f.read).toHaveBeenCalledOnce();
  expect((await f.service.connect({ ...f.fields, address: "person@mail.example" })).ok).toBe(true);
  expect(f.host.prompt(f.bot)).not.toContain("person@mail.example");
  f.access.personal = false;
  expect(f.host.mounts(f.bot)).toBe(false);
  expect(f.host.prompt(f.bot)).toBe("");
  expect(await invoke(f.bot.id)).toMatchObject({ isError: true });
  expect(f.read).toHaveBeenCalledOnce();
  const disconnected = (await f.disconnect()).result;
  expect(disconnected.address).toBeUndefined();
  const shared = { useShared: true, disconnectedRevision: disconnected.disconnectedRevision };
  expect(new EmailStore(f.dataDir).forBot(f.bot.id)).toEqual([]);
  expect(f.host.mounts(f.bot)).toBe(false);
  expect(f.host.mounts(f.other)).toBe(true);
  expect(await f.call("PUT", shared)).toEqual({ status: 403, result: { error: "bot_email_permission_required" } });
  f.access.personal = true;
  expect(await f.call("PUT", shared, false)).toEqual({ status: 403, result: { error: "bot_address_unavailable" } });
  expect((await f.call("PUT", shared)).status).toBe(200);
  expect(f.host.prompt(f.bot)).toContain("person@mail.example");
  f.service.store.remove("person@mail.example");
  expect(f.host.mounts(f.bot)).toBe(false);
});
it("requires fresh shared access approval after a different mailbox is connected and disconnected", async () => {
  const f = fixture();
  await f.service.connect({ ...f.fields, address: "person@example.test" });
  await f.call("POST", f.fields);
  const first = (await f.disconnect()).result.disconnectedRevision;
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  expect(first).not.toBe(f.service.store.disconnectedRevision(f.bot.id));
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const pending = f.call("PUT", { useShared: true, disconnectedRevision: first }, true, waiting);
  await f.call("POST", { ...f.fields, address: "replacement@example.test" });
  const current = (await f.disconnect()).result.disconnectedRevision;
  expect(current).not.toBe(first);
  release();
  expect((await pending).status).toBe(409);
  expect((await f.call("PUT", { useShared: true })).status).toBe(400);
  expect(f.service.store.forBot(f.bot.id)).toEqual([]);
  expect((await f.call("PUT", { useShared: true, disconnectedRevision: current })).status).toBe(200);
  expect(f.service.store.forBot(f.bot.id).map(account => account.address)).toEqual(["person@example.test"]);
});

it("returns only the provider sign-in guidance without credentials, server errors or shared Gmail OAuth", async () => {
  const f = fixture();
  const outlook = await f.call("POST", { ...f.fields, address: "test@outlook.com" });
  expect(outlook.result).toEqual({ ok: false, signIn: { provider: "Microsoft", app: "outlook" } });
  expect(f.mailbox).not.toHaveBeenCalled();
  f.mailbox.mockRejectedValue(new EmailError("password", "Private server reply " + f.fields.password));
  const gmail = await f.call("POST", { ...f.fields, address: "test@gmail.com" });
  expect(gmail.result).toEqual({ ok: false, signIn: { provider: "Google", appPasswordUrl: "https://myaccount.google.com/apppasswords" } });
  expect(f.service.store.dedicated(f.bot.id)).toBeUndefined();
});

it("only a chosen matching routine wakes the bot and each new UID is delivered once without sender-controlled text", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  await vi.advanceTimersByTimeAsync(60_001);
  expect(f.recent).not.toHaveBeenCalled();
  const old = await f.approval();
  expect((await f.call("PUT", { ...old, routine: "other", revision: "0".repeat(64) })).status).toBe(409);
  f.webhooks.update(f.hook.id, { prompt: "Review the new message" });
  expect((await f.call("PUT", old)).status).toBe(409);
  const armed = await f.arm();
  expect(armed.result.active).toBe(f.hook.id);
  await vi.advanceTimersByTimeAsync(120_100);
  expect(f.enqueue).toHaveBeenCalledOnce();
  const delivery = f.enqueue.mock.calls[0]![0];
  expect(delivery.prompt).toContain("email.received");
  expect(delivery.prompt).not.toContain(f.fields.address);
  f.access.deliveryId = delivery.deliveryId;
  const { disconnectedRevision } = (await f.disconnect()).result;
  await vi.advanceTimersByTimeAsync(120_100);
  expect(f.recent).toHaveBeenCalledTimes(3);
  const invoke = () => f.host.handle({ method: "tools/call", params: { name: "EMAIL_LIST_MAILBOXES", arguments: {} } },
    { botId: f.bot.id, threadId: "t1" }, () => {});
  await f.service.connect({ address: "person@other.test", password: "personal-fixture" });
  expect((await f.call("PUT", { useShared: true, disconnectedRevision })).status).toBe(200);
  expect(await invoke()).toMatchObject({ isError: true });
  expect(f.host.prompt(f.bot, "t1")).toBe("");
  expect(f.host.integration(f.bot, () => "fixture", "http://127.0.0.1:1", "t1")).toBeNull();
  await f.call("POST", f.fields);
  expect(await invoke()).toMatchObject({ isError: true });
  expect(f.read).not.toHaveBeenCalled();
});

it.each(["replacement@mail.example", "mai@mail.example"])("rejects stale approvals including reconnecting %s", async address => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  const old = await f.approval();
  expect(old.assignment).toMatch(/^[a-f0-9]{64}$/);
  expect(old.assignment).not.toBe(f.service.store.assignmentId(f.bot.id));
  expect((await f.disconnect()).status).toBe(200);
  const current = (await f.call("POST", { ...f.fields, address })).result.value;
  expect(current.assignment).not.toBe(old.assignment);
  expect((await f.call("PUT", old)).status).toBe(409);
  expect((await f.call("PUT", { routine: old.routine, revision: old.revision })).status).toBe(400);
  expect(f.recent).not.toHaveBeenCalled();
  expect((await f.arm()).status).toBe(200);
  expect((await f.call("PUT", { assignment: old.assignment, routine: null })).status).toBe(409);
  expect((await f.call("DELETE", { assignment: old.assignment })).status).toBe(409);
  expect((await f.call("DELETE")).status).toBe(409);
  expect((await f.call("GET")).result).toMatchObject({ address, assignment: current.assignment, active: f.hook.id });
  await f.disconnect();
});

it("a pause supersedes an older enable still reading its request body but permits a fresh start", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  const approval = await f.approval();
  expect((await f.arm()).status).toBe(200);
  let release!: () => void;
  const bodyReady = new Promise<void>(resolve => { release = resolve; });
  const pending = f.call("PUT", approval, true, bodyReady);
  expect((await f.call("PUT", { assignment: approval.assignment, routine: null })).status).toBe(200);
  release();
  expect((await pending).status).toBe(409);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.recent).toHaveBeenCalledOnce();
  expect(f.enqueue).not.toHaveBeenCalled();
  expect((await f.arm()).status).toBe(200);
  await f.disconnect();
});

it("refuses incoming and outgoing login aliases on connect, import, and outgoing repair", async () => {
  const f = fixture();
  const logins = { imapHost: "imap.host.test", smtpHost: "smtp.host.test", username: "login-7", smtpUsername: "relay-9" };
  await f.call("POST", { ...f.fields, ...logins });
  expect((await f.service.connect({ ...f.fields, ...logins, address: "alias@provider.test", username: "LOGIN-7", imapPort: 143 })).ok).toBe(false);
  const other = { address: "other@provider.test", password: "other-credential", ...logins, username: "other", smtpUsername: "other" };
  expect((await f.service.connect(other)).ok).toBe(true);
  expect((await f.service.checkOutgoing(other.address, { smtpHost: logins.smtpHost, smtpUsername: logins.smtpUsername })).ok).toBe(false);
  const shared = f.service.store.get(other.address)!;
  expect(shared.smtpUsername ?? shared.username).toBe("other");
  expect(f.service.adopt([{ ...shared, address: "import@provider.test", username: "login-7" }])).toEqual({ kept: 1, adopted: 0 });
  expect(f.service.store.assign("b2", { ...shared, address: "second@provider.test", username: "login-7" }, TEXTING_TERMS)).toBe(false);
  await f.disconnect();
  expect((await f.call("POST", { ...f.fields, ...logins, username: "other" })).result.ok).toBe(false);
});

it.each(["replacement", "quarantine"])("rejects a %s while the setup body is still being read", async change => {
  const f = fixture();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const pending = f.call("POST", f.fields, true, waiting);
  if (change === "replacement") f.access.instance = { ...f.bot };
  else f.service.store.quarantine(f.bot.id);
  release();
  expect((await pending).status).toBe(409);
  expect(f.mailbox).not.toHaveBeenCalled();
  expect(f.sending).not.toHaveBeenCalled();
  expect(f.service.store.dedicated(f.bot.id)).toBeUndefined();
});

it.each([["IMAP", "replacement"], ["SMTP", "replacement"], ["IMAP", "quarantine"], ["SMTP", "quarantine"]])(
  "does not attach credentials after %s verification meets a same-ID %s", async (phase, change) => {
    const f = fixture();
    if (change === "quarantine") f.service.store.quarantine(f.bot.id);
    const original = f.service.store.disconnectedRevision(f.bot.id);
    const assign = vi.spyOn(f.service.store, "assign");
    let entered!: () => void, finish!: () => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    if (phase === "IMAP") f.mailbox.mockImplementationOnce(async () => { entered(); await pending; return { messages: 0 }; });
    else f.sending.mockImplementation(async login => { if (login) { entered(); await pending; } });
    const connecting = f.call("POST", f.fields);
    await checking;
    if (change === "replacement") {
      f.access.instance = null;
      f.service.store.forget(f.bot.id);
      f.access.instance = { ...f.bot };
    } else {
      f.service.store.quarantine(f.bot.id);
    }
    const revision = f.service.store.disconnectedRevision(f.bot.id);
    if (change === "quarantine") expect(revision).not.toBe(original);
    else expect(revision).toBe(original);
    finish();
    expect((await connecting).result.ok).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    if (phase === "IMAP") expect(f.sending).not.toHaveBeenCalled();
    const persisted = new EmailStore(f.dataDir);
    expect(persisted.dedicated(f.bot.id)).toBeUndefined();
    expect(persisted.disconnectedRevision(f.bot.id)).toBe(revision);
    expect(persisted.secretValues()).not.toContain(f.fields.password);
  });

it("cancels an unfinished connection without retaining its credentials", async () => {
  const f = fixture();
  let entered!: () => void, finish!: () => void;
  const checking = new Promise<void>(resolve => { entered = resolve; });
  f.mailbox.mockImplementationOnce(async () => { entered(); await new Promise<void>(resolve => { finish = resolve; }); return { messages: 0 }; });
  const connecting = f.call("POST", f.fields);
  await checking;
  expect((await f.call("DELETE")).status).toBe(200);
  finish();
  expect((await connecting).result.ok).toBe(false);
  expect(f.service.store.dedicated(f.bot.id)).toBeUndefined();
});

const hooks = { idle: () => true, pause: () => {}, resume: () => {}, flush: async () => {} };

it("holds the arrival cursor during backup and keeps backup out of an in-flight webhook dispatch", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  await f.arm();
  const claim = vi.spyOn(f.service.store, "claimMailRun");
  let finishPoll!: () => void, finishDispatch!: () => void;
  const imap = new Promise<void>(resolve => { finishPoll = resolve; });
  const dispatch = new Promise<void>(resolve => { finishDispatch = resolve; });
  f.recent.mockImplementationOnce(async () => { await imap; return { cursor: { validity: "55", next: 13 }, uid: 12 }; });
  const receive = f.webhooks.receive.bind(f.webhooks);
  const receiving = vi.spyOn(f.webhooks, "receive").mockImplementationOnce(async (...args) => { await dispatch; return receive(...args); });
  await vi.advanceTimersByTimeAsync(60_000);
  await f.maintenance.run(async () => {
    finishPoll();
    await vi.advanceTimersByTimeAsync(1);
    expect(claim).not.toHaveBeenCalled();
    expect(receiving).not.toHaveBeenCalled();
  }, hooks);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.recent.mock.calls.map(call => call[2]?.next)).toEqual([undefined, 12, 12]);
  expect(claim).toHaveBeenCalledOnce();
  expect(receiving).toHaveBeenCalledOnce();
  await expect(f.maintenance.run(async () => {}, hooks)).rejects.toMatchObject({ status: 409 });
  finishDispatch();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.enqueue).toHaveBeenCalledOnce();
  await f.maintenance.run(async () => {}, hooks, true);
  expect(f.maintenance.pendingRestore).toBe(true);
  f.recent.mockResolvedValue({ cursor: { validity: "55", next: 14 }, uid: 13 });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(claim).toHaveBeenCalledOnce();
  expect(f.enqueue).toHaveBeenCalledOnce();
});

it("stops an in-flight poll when app permissions or the chosen routine change", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  await f.arm();
  let done!: () => void;
  f.recent.mockImplementationOnce(async () => { await new Promise<void>(resolve => { done = resolve; }); return { cursor: { validity: "55", next: 13 }, uid: 12 }; });
  await vi.advanceTimersByTimeAsync(60_000);
  f.access.allowed = false;
  expect((await f.call("GET")).result.active).toBeUndefined();
  done();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.enqueue).not.toHaveBeenCalled();
  f.access.allowed = true;
  await f.arm();
  f.webhooks.update(f.hook.id, { enabled: false });
  expect((await f.call("GET")).result.active).toBeUndefined();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.enqueue).not.toHaveBeenCalled();
});

it("keeps the rolling 20-run limit across repeated starts, reconnects and restarts", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.recent.mockImplementation(async (_account, _guard, cursor) => cursor ? { uid: cursor.next, cursor: { ...cursor, next: cursor.next + 1 } } : { cursor: { validity: "55", next: 12 } });
  await f.call("POST", f.fields);
  const first = await f.arm();
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect((await f.arm()).result.until).toBe(first.result.until);
  await vi.advanceTimersByTimeAsync(21 * 60_000);
  expect(f.enqueue).toHaveBeenCalledTimes(20);
  expect((await f.call("GET")).result.active).toBeUndefined();
  await f.disconnect();
  await f.call("POST", f.fields);
  expect((await f.arm()).status).toBe(409);
  expect(new EmailStore(f.dataDir).canStartMailRun(f.bot.id)).toBe(false);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect((await f.arm()).status).toBe(200);
  expect((await f.call("PUT", { routine: null, assignment: (await f.approval()).assignment })).status).toBe(200);
});

it("keeps the same mailbox cursor across a transient network failure and stops on refusal", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  await f.arm();
  f.recent.mockRejectedValueOnce(new EmailError("network", "Temporary failure"));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.recent.mock.calls.map(call => call[2]?.next)).toEqual([undefined, 12, 12]);
  expect(f.enqueue).toHaveBeenCalledOnce();
  f.recent.mockRejectedValueOnce(new EmailError("password", "Refused"));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(f.recent).toHaveBeenCalledTimes(4);
});

it.each(["password", "refused"] as const)("reports %s privately without retrying or resuming a changed inbox", async code => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  await f.arm();
  const lastCheck = Date.now();
  f.recent.mockRejectedValueOnce(new EmailError(code, "Private diagnostic"));
  await vi.advanceTimersByTimeAsync(180_000);
  const state = (await f.call("GET")).result;
  expect(state).toMatchObject({ interruptedAt: lastCheck, checkAccess: true });
  expect(JSON.stringify(state)).not.toContain("Private diagnostic");
  expect(state.active).toBeUndefined();
  expect(f.recent).toHaveBeenCalledTimes(2);
  expect(f.enqueue).not.toHaveBeenCalled();
  expect((await f.arm()).result.checkAccess).toBeUndefined();
});

it("reports interrupted monitoring with the last successful check and clears it after explicit reapproval", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.call("POST", f.fields);
  await f.arm();
  const lastCheck = Date.now();
  for (let i = 0; i < 3; i++) f.recent.mockRejectedValueOnce(new EmailError("network", "Temporary failure"));
  await vi.advanceTimersByTimeAsync(240_000);
  const state = (await f.call("GET")).result;
  expect(state.active).toBeUndefined();
  expect(state.interruptedAt).toBe(lastCheck);
  expect(state.checkAccess).toBe(false);
  expect(f.recent).toHaveBeenCalledTimes(4);
  expect(f.enqueue).not.toHaveBeenCalled();
  expect((await f.arm()).result.interruptedAt).toBeUndefined();
});
