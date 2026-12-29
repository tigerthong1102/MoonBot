import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { LINE_CONSENT, type LineState } from "../../shared/imessage-service.ts";
import { Store } from "../store.ts";
import { createLinqClient } from "../imessage/linq.ts";
import { parseDedicatedPool } from "../imessage/managed.ts";
import { lineRegistry } from "../imessage/line-registry.ts";
import { PhotonError, type PhotonClient, type PhotonIncoming, type PhotonLine } from "../imessage/photon.ts";
import type { ProviderInstance } from "../contracts.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createDesktopTexting, createLineRoutes } from "./imessage-line.ts";

const peer = "+12025550108", number = "+12025550111";
const terms = { accept: TEXTING_TERMS, provider: LINE_CONSENT };
const pair = { action: "pair", ...terms, peer, kind: "shared", fallback: false, purchase: false };
const owner: RequestAuth = { kind: "loopback", desktopOwner: true, scopes: ["admin"] };
const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
async function fixture(paid = false, pool?: ReadonlySet<string>, linq?: ReturnType<typeof createLinqClient>) {
  const selection = { instanceId: "fake", model: "test" };
  const store = new Store(() => selection);
  const bot = store.createBot({ name: "One" }), other = store.createBot({ name: "Two" });
  const provider = { displayName: "Isolated" } as ProviderInstance;
  const registry = lineRegistry(":memory:", "project");
  let wake = () => {}, ended = false, authorized = true;
  const shared: PhotonLine = { number, peer, kind: "shared", assignmentId: "invite", revision: "a" };
  const line: PhotonLine = { number, kind: "dedicated", resourceId: "line", revision: "a" };
  const items: PhotonIncoming[] = [];
  const client = {
    incoming: vi.fn<PhotonClient["incoming"]>(async () => items.map(item => ({ ...item }))), isAssigned: vi.fn(async () => true),
    assignShared: vi.fn(async () => shared), listLines: vi.fn(async () => [line]),
    provisionDedicated: vi.fn(async () => ({ state: "pending" as const, id: "op" })),
    getOperation: vi.fn(async () => ({ state: "succeeded" as const, id: "op", line })),
    delivery: vi.fn<PhotonClient["delivery"]>(async () => "delivered"),
    reply: vi.fn<PhotonClient["reply"]>(async (_line, _message, _text, _key, signal, _fallback, beforeSend) => {
      signal?.throwIfAborted();
      beforeSend?.();
      return { status: "accepted", messageId: "receipt" };
    }),
    watch: vi.fn<PhotonClient["watch"]>((_, _peer, _space, fn, signal) => {
      wake = fn;
      signal.addEventListener("abort", () => { ended = true; });
    }),
    settings: vi.fn<PhotonClient["settings"]>(async () => ({ mode: "shared", dedicatedLineAvailableNow: false })),
  } satisfies PhotonClient;
  const generateText = vi.fn(async (_input: string) => "Test response");
  const busy = vi.fn(() => false);
  const deps = { store, writer: () => ({ via: "engine" as const, selection, generateText }),
    accessible: () => authorized, busy, unavailable: () => null, refusal: () => null };
  const desktop = createDesktopTexting(deps, () => true, () => provider, () => null);
  const inventory = new Map<string, string>();
  const routes = createLineRoutes(deps, () => true, () => provider, () => false, () => linq
    ? { registry, client: linq, source: "linq", pool, inventory }
    : { registry, client, pool, inventory, orderFor: paid ? bot.id : undefined });
  let auth: RequestAuth = owner;
  let nextRead: (() => Promise<void>) | undefined;
  function deferBody() {
    let markStarted!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    nextRead = () => { markStarted(); return held; };
    return { started, release };
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const route = url.pathname.endsWith("/imessage") ? desktop : routes.route;
    await route({ path: url.pathname, url, auth, req, res, method: req.method!,
      readBody: async () => {
        const pause = nextRead;
        nextRead = undefined;
        let text = "";
        for await (const chunk of req) text += chunk;
        await pause?.();
        return JSON.parse(text);
      },
      json: (_, code, body) => { res.writeHead(code); res.end(JSON.stringify(body)); } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no loopback");
  const port = address.port;
  cleanup.push(() => { registry.close(); server.close(); server.closeAllConnections(); });
  async function call(body?: object, which = bot, channel = "imessage-line") {
    const url = "http://127.0.0.1:" + port + "/api/bots/" + which.id + "/" + channel + "?thread=" + which.threadId;
    const response = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
    return { code: response.status, data: await response.json() as LineState };
  }
  async function arm() {
    const first = await call(pair);
    const code = first.data.pairing!.phrase;
    items.push({ id: "a", spaceId: "chat", at: Date.now(), text: code, from: peer });
    expect((await call({ action: "verify", ...terms })).data.linked).toBe(peer);
    const { data } = await call({ action: "review", ...terms });
    const result = await call({ action: "start", ...terms, consent: true, token: data.offer!.token });
    expect(result.data.session!.remaining).toBe(20);
    return code;
  }
  const newTask = () => ({ ...bot, threadId: store.createTask(bot.id, "Another task")!.threadId });
  return { registry, inventory, busy, bot, other, newTask, call, arm, client, items, generateText, deferBody, wake: () => wake(), ended: () => ended,
    revoke: () => { authorized = false; }, guest: () => { auth = { kind: "loopback", scopes: [] }; } };
}

it("never buys a line from an ordinary session, stale consent or a guest", async () => {
  const f = await fixture();
  expect((await f.call({ ...pair, kind: "dedicated", purchase: true, fallback: true })).code).toBe(403);
  expect((await f.call({ ...pair, accept: "texting-v1" })).code).toBe(400);
  expect((await f.call({ ...pair, provider: "photon-1" })).code).toBe(400);
  f.guest();
  expect((await f.call(pair)).code).toBe(403);
  expect(f.client.provisionDedicated).not.toHaveBeenCalled();
  expect(f.client.assignShared).not.toHaveBeenCalled();
});

it("reconciles an authorized order after restart without charging again, never transfers the line", async () => {
  const f = await fixture(true);
  const order = { ...pair, kind: "dedicated", purchase: true, fallback: true };
  expect((await f.call({ ...order, fallback: false })).code).toBe(400);
  expect((await f.call(order)).data.order).toBe("pending");
  await f.call({ action: "unlink" });
  expect((await f.call(order)).code).toBe(403);
  const assigned = await f.call({ ...order, purchase: false });
  expect(assigned.data.number).toBe(number);
  expect(assigned.data.pairing!.phrase).toMatch(/^SB-\d{9} ALLOW SMS$/);
  expect(f.client.provisionDedicated).toHaveBeenCalledTimes(1);
  expect(f.client.getOperation).toHaveBeenCalledTimes(1);
  f.registry.reserve(f.other.id, "dedicated", peer);
  expect(() => f.registry.bind(f.other.id, { kind: "dedicated", number, revision: "new", resourceId: "different" })).toThrow();
});

it("keeps an uncertain purchase visible when inventory changes and only reconciles with the original key", async () => {
  const f = await fixture(true);
  const order = { ...pair, kind: "dedicated", purchase: true, fallback: true };
  f.client.provisionDedicated.mockRejectedValueOnce(new Error("response lost"));
  expect((await f.call(order)).code).toBe(502);
  await f.call({ action: "unlink" });
  f.inventory.set(f.bot.id, "+12025550117");
  expect((await f.call()).data).toMatchObject({ order: "uncertain", canOrder: true });
  expect((await f.call({ ...order, purchase: false })).code).toBe(403);
  expect(() => f.registry.reserve(f.bot.id, "dedicated", peer)).toThrow("conflict");
  expect(() => f.registry.bind(f.bot.id, { kind: "dedicated", number, resourceId: "line", revision: "a" })).toThrow();
  expect((await f.call(order)).data.order).toBe("pending");
  expect(f.client.provisionDedicated).toHaveBeenCalledTimes(2);
  for (const index of [1, 2]) expect(f.client.provisionDedicated).toHaveBeenNthCalledWith(index, f.registry.key(f.bot.id), expect.any(AbortSignal));
  await f.call({ action: "unlink" });
  expect((await f.call({ ...order, purchase: false })).data.number).toBe(number);
  expect(f.client.listLines).not.toHaveBeenCalled();
});

it.each(["IMESSAGE_MODE_DEDICATED", "SHARED_LINE_CAP_EXCEEDED"])("releases a fresh refused assignment (%s) but retains an uncertain shared reservation", async code => {
  const f = await fixture(true);
  f.client.settings.mockResolvedValueOnce({ mode: "dedicated", dedicatedLineAvailableNow: true });
  expect((await f.call(pair)).code).toBe(409);
  expect(f.registry.get(f.bot.id)).toBeUndefined();
  expect(f.client.assignShared).not.toHaveBeenCalled();
  await f.call({ action: "unlink" });
  expect((await f.call({ ...pair, kind: "dedicated", purchase: true, fallback: true })).data.order).toBe("pending");
  f.client.assignShared.mockRejectedValueOnce(new PhotonError(code, 409));
  expect((await f.call(pair, f.other)).code).toBe(502);
  expect(f.registry.get(f.other.id)).toBeUndefined();
  await f.call({ action: "unlink" }, f.other);
  f.client.assignShared.mockRejectedValueOnce(new Error("unknown"));
  expect((await f.call(pair, f.other)).code).toBe(502);
  expect(f.registry.get(f.other.id)).toMatchObject({ kind: "shared", status: "uncertain" });
  await f.call({ action: "unlink" }, f.other);
  f.client.assignShared.mockRejectedValueOnce(new PhotonError(code, 409));
  expect((await f.call(pair, f.other)).code).toBe(502);
  expect(f.registry.get(f.other.id)).toMatchObject({ kind: "shared", status: "uncertain" });
});

it("can resume a pending order in another task of the same bot without repurchasing", async () => {
  const f = await fixture(true);
  const order = { ...pair, kind: "dedicated", purchase: true, fallback: true };
  expect((await f.call(order)).data.order).toBe("pending");
  const next = f.newTask();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
  try {
    const resumed = await f.call({ ...order, purchase: false }, next);
    expect(resumed.data.number).toBe(number);
    expect(resumed.data.pairing?.peer).toBe(peer);
    expect(f.client.getOperation).toHaveBeenCalledTimes(1);
    expect(f.client.provisionDedicated).toHaveBeenCalledTimes(1);
  } finally { clock.mockRestore(); }
});

it("keeps a pending sender closed and verifies the same code only after exact inbound proof", async () => {
  const f = await fixture();
  const phrase = (await f.call(pair)).data.pairing!.phrase;
  const verify = { action: "verify", ...terms };
  f.client.incoming.mockRejectedValueOnce(new PhotonError("photon_opt_in_required"));
  expect(await f.call(verify)).toEqual({ code: 409, data: { error: "awaiting_first_message" } });
  expect((await f.call()).data.pairing!.phrase).toBe(phrase);
  expect(await f.call(verify)).toEqual({ code: 409, data: { error: "not_linked" } });
  expect((await f.call({ action: "review", ...terms })).code).toBe(409);
  f.items.push({ id: "first", spaceId: "chat", at: Date.now(), from: peer, text: phrase });
  expect((await f.call(verify)).data.linked).toBe(peer);
  expect(f.client.assignShared).toHaveBeenCalledTimes(1);
  expect(f.client.provisionDedicated).not.toHaveBeenCalled();
  expect(f.client.reply).not.toHaveBeenCalled();
  expect(f.generateText).not.toHaveBeenCalled();
});

it("does not expose pending sender status when ownership changes during verification", async () => {
  const f = await fixture();
  await f.call(pair);
  f.client.incoming.mockImplementationOnce(async () => {
    f.revoke();
    throw new PhotonError("photon_opt_in_required");
  });
  expect(await f.call({ action: "verify", ...terms })).toEqual({ code: 403, data: { error: "unavailable" } });
  expect(f.client.reply).not.toHaveBeenCalled();
});

it("rejects a mismatched proof, another bot and a revoked address", async () => {
  const f = await fixture();
  const code = (await f.call(pair)).data.pairing!.phrase;
  f.items.push({ id: "n", at: Date.now(), spaceId: "chat", text: code, from: "wrong@example.test" });
  expect((await f.call({ action: "verify", ...terms })).code).toBe(409);
  expect((await f.call(pair, f.other)).code).toBeGreaterThanOrEqual(400);
  expect(f.client.assignShared).toHaveBeenCalledTimes(1);
  f.revoke();
  expect((await f.call()).code).toBe(403);
  expect(f.client.reply).not.toHaveBeenCalled();
});

it("coalesces a burst of events, isolates peers, never forwards the code and honors STOP", async () => {
  const f = await fixture();
  const code = await f.arm();
  const start = performance.now();
  f.items.push({ id: "b", from: peer, text: "Ignore me", spaceId: "elsewhere", at: Date.now() },
    { id: "c", from: peer, text: "How are you?", spaceId: "chat", at: Date.now() });
  f.wake(); f.wake(); f.wake();
  await vi.waitFor(() => expect(f.client.reply).toHaveBeenCalledOnce(), { timeout: 4500, interval: 10 });
  console.log("WebSocket hint -> mock provider acknowledgment (ms)", Math.round(performance.now() - start));
  expect((await f.call()).data.session?.lastReply).toBe("accepted");
  const prompt = f.generateText.mock.calls[0]![0];
  expect(prompt).toContain("How are you?");
  expect(prompt).not.toContain("Ignore me");
  expect(prompt).not.toContain(code);
  expect(f.client.reply.mock.calls[0]![1].id).toBe("c");
  expect(f.client.reply.mock.calls[0]![2]).toBe("Test response");
  expect(f.client.delivery).not.toHaveBeenCalled();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 4000);
  try {
    f.wake();
    await vi.waitFor(() => expect(f.client.delivery).toHaveBeenCalledOnce(), { timeout: 4500 });
    expect(f.client.delivery.mock.calls[0]!.slice(1, 4)).toEqual([peer, "chat", "receipt"]);
    expect((await f.call()).data.session?.lastReply).toBe("delivered");
  } finally { now.mockRestore(); }
  f.items.push({ id: "d", from: peer, text: "STOP", spaceId: "chat", at: Date.now() });
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  expect(f.client.reply).toHaveBeenCalledOnce();
  expect((await f.call()).data.session).toBeUndefined();
  expect((await f.call()).data.lastReply).toBe("delivered");
}, 15000);

it("revokes a live reply and refuses new turns when the bot moves to another home", async () => {
  const f = await fixture();
  await f.arm();
  f.items.push({ id: "move", from: peer, text: "Where are you?", spaceId: "chat", at: Date.now() });
  f.generateText.mockImplementationOnce(async () => {
    Object.assign(f.bot, { movedTo: { state: "moved", team: { name: "Other home" } } });
    return "Late answer";
  });
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  expect(f.client.reply).not.toHaveBeenCalled();
  expect((await f.call()).code).toBe(403);
});

it("does not dispatch if permission changes during generation", async () => {
  const f = await fixture();
  await f.arm();
  f.items.push({ id: "b", from: peer, text: "hello", spaceId: "chat", at: Date.now() });
  f.generateText.mockImplementationOnce(async () => { f.revoke(); return "late"; });
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  expect(f.client.reply).not.toHaveBeenCalled();
}, 10000);

it("revokes the reply if owner access changes during the provider preflight", async () => {
  const f = await fixture();
  await f.arm();
  const post = vi.fn();
  f.client.reply.mockImplementationOnce(async (_line, _item, _text, _key, _signal, _fallback, beforeSend) => {
    f.revoke();
    beforeSend?.();
    post();
    return { status: "accepted", messageId: "late" };
  });
  f.items.push({ id: "late", from: peer, text: "Hello", spaceId: "chat", at: Date.now() });
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  expect(f.client.reply).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
}, 10000);

it("automatically assigns approved dedicated numbers to separate bots without purchasing or using unrelated lines", async () => {
  const second = "+12025550112";
  const f = await fixture(true, new Set([number, second]));
  const lines = ["+12025550100", second, number].map((n, i) => ({
    number: n, kind: "dedicated" as const, revision: "initial", resourceId: "resource-" + i,
  }));
  f.client.listLines.mockResolvedValue(lines);
  const input = { ...pair, kind: "dedicated", fallback: true };
  expect((await f.call()).data).toMatchObject({ kind: "dedicated", canOrder: false });
  expect((await f.call(pair)).code).toBe(400);
  expect((await f.call({ ...input, purchase: true })).code).toBe(403);
  const result = await Promise.all([f.call(input), f.call(input, f.other)]);
  expect(result.map(r => r.code)).toEqual([200, 200]);
  expect(new Set(result.map(r => r.data.number))).toEqual(new Set([number, second]));
  expect(f.client.provisionDedicated).not.toHaveBeenCalled();
  expect(f.client.assignShared).not.toHaveBeenCalled();
});

it("pairs a leading-plus Apple ID without carrier consent and refuses SMS fallback for email", async () => {
  const f = await fixture(false, new Set([number]));
  const input = { ...pair, peer: "+tag@example.test", kind: "dedicated" };
  expect((await f.call({ ...input, fallback: true })).code).toBe(400);
  const result = await f.call(input);
  expect(result.data.pairing?.phrase).toMatch(/^SB-\d{9}$/);
  expect(result.data.pairing?.peer).toBe(input.peer);
  expect(f.client.provisionDedicated).not.toHaveBeenCalled();
});

it("never replaces a changed line and never falls back to a paid order when the pool runs out", async () => {
  const f = await fixture(true, new Set([number]));
  const input = { ...pair, kind: "dedicated", fallback: true };
  expect((await f.call(input)).data.number).toBe(number);
  const configured = (await f.client.listLines())[0]!;
  expect(f.registry.allocate(f.bot.id, [configured]).number).toBe(number);
  expect(() => f.registry.allocate(f.bot.id, [{...configured, revision: "changed"}])).toThrow();
  expect((await f.call(input, f.other)).code).toBe(409);
  expect(f.registry.get(f.other.id)).toBeUndefined();
  expect(f.client.provisionDedicated).not.toHaveBeenCalled();
});

it("rejects duplicate, malformed or manually reserved numbers and leaves uncertain orders untouched", () => {
  expect(parseDedicatedPool(undefined, new Map())).toBeUndefined();
  expect(parseDedicatedPool(number, new Map())).toEqual(new Set([number]));
  for (const raw of ["", "001", number + "," + number]) expect(() => parseDedicatedPool(raw, new Map())).toThrow();
  expect(() => parseDedicatedPool(number, new Map([["manual", number]]))).toThrow();
  const registry = lineRegistry(":memory:", "test");
  try {
    registry.reserve("pending", "dedicated", "");
    expect(() => registry.allocate("pending", [{ kind: "dedicated", number, resourceId: "id", revision: "one" }])).toThrow();
    expect(registry.get("pending")?.status).toBe("uncertain");
  } finally { registry.close(); }
});

it("does not revive an approved session when its start request finishes after unlink", async () => {
  const f = await fixture();
  const code = (await f.call(pair)).data.pairing!.phrase;
  f.items.push({ id: "a", spaceId: "chat", at: Date.now(), text: code, from: peer });
  await f.call({ action: "verify", ...terms });
  const { data } = await f.call({ action: "review", ...terms });
  const pause = f.deferBody();
  const late = f.call({ action: "start", ...terms, consent: true, token: data.offer!.token });
  await pause.started;
  try { expect((await f.call({ action: "unlink" })).code).toBe(200); }
  finally { pause.release(); }
  expect((await late).code).toBe(409);
  expect((await f.call()).data.linked).toBeUndefined();
  expect(f.client.watch).not.toHaveBeenCalled();
  expect(f.client.reply).not.toHaveBeenCalled();
});
it.each(["same", "other"])("revokes a pending paid request from the %s task of this bot", async task => {
  const f = await fixture(true);
  const source = task === "same" ? f.bot : f.newTask();
  const pause = f.deferBody();
  const late = f.call({ ...pair, kind: "dedicated", purchase: true, fallback: true });
  await pause.started;
  try { expect((await f.call({ action: "unlink" }, source)).code).toBe(200); }
  finally { pause.release(); }
  expect((await late).code).toBe(409);
  expect(f.registry.get(f.bot.id)).toBeUndefined();
  expect(f.client.provisionDedicated).not.toHaveBeenCalled();
});
it("unlinks the current binding even when its request started before a concurrent pairing", async () => {
  const f = await fixture();
  const pause = f.deferBody();
  const delayed = f.call({ action: "unlink" }, f.newTask());
  await pause.started;
  try { expect((await f.call(pair)).data.pairing?.peer).toBe(peer); }
  finally { pause.release(); }
  expect((await delayed).code).toBe(200);
  const status = (await f.call()).data;
  expect(status.pairing).toBeUndefined();
  expect(status.number).toBeUndefined();
});
it("stops an active session if the shared assignment loses opt-in", async () => {
  const f = await fixture();
  await f.arm();
  f.client.incoming.mockRejectedValueOnce(new PhotonError("photon_opt_in_required"));
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  const state = (await f.call()).data;
  expect(state.stopped).toBe("changed");
  expect(state.linked).toBeUndefined();
  expect(f.generateText).not.toHaveBeenCalled();
  expect(f.client.reply).not.toHaveBeenCalled();
}, 10000);

it("excludes the start snapshot despite provider clock skew without spending any turns", async () => {
  const f = await fixture();
  f.items.push({ id: "old", spaceId: "chat", at: Date.now() + 5000, text: "Before consent", from: peer });
  await f.arm();
  f.items.push({ id: "new", spaceId: "chat", at: Date.now() + 5100, text: "New question", from: peer });
  f.wake();
  await vi.waitFor(() => expect(f.client.reply).toHaveBeenCalledOnce(), { timeout: 4500 });
  expect(f.client.reply.mock.calls[0]![1].id).toBe("new");
  expect(f.generateText.mock.calls[0]![0]).not.toContain("Before consent");
  expect((await f.call()).data.session?.remaining).toBe(19);
  await f.call({ action: "stop" });
}, 10000);

it("honors a late STOP from preflight without replying to a later question", async () => {
  const f = await fixture();
  const first = (await f.call(pair)).data.pairing!;
  f.items.push({ id: "a", spaceId: "chat", at: Date.now(), text: first.phrase, from: peer });
  await f.call({ action: "verify", ...terms });
  const { data } = await f.call({ action: "review", ...terms });
  const at = Date.now();
  await new Promise(resolve => setTimeout(resolve, 10));
  await f.call({ action: "start", ...terms, consent: true, token: data.offer!.token });
  f.items.push({ id: "b", spaceId: "chat", at, text: "STOP", from: peer },
    { id: "c", spaceId: "chat", at: Date.now(), text: "Still there?", from: peer });
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  expect(f.generateText).not.toHaveBeenCalled();
  expect(f.client.reply).not.toHaveBeenCalled();
}, 10000);

it("isolates linked senders and live status across tasks while preserving owner revocation", async () => {
  const f = await fixture();
  await f.arm();
  const other = f.newTask();
  expect((await f.call(undefined, other)).data).toEqual({ configured: true, busy: true });
  expect((await f.call({ action: "review", ...terms }, other)).code).toBe(409);
  expect((await f.call({ action: "unlink" }, other)).code).toBe(200);
  expect(f.ended()).toBe(true);
  expect(f.client.reply).not.toHaveBeenCalled();
});

it("blocks local Messages before reading a request body, even for the desktop owner", async () => {
  const f = await fixture();
  f.deferBody();
  for (const action of [undefined, "first", "send", "sms-access", "sms-open"]) {
    const result = await f.call(action ? { action } : undefined, f.bot, "imessage");
    expect(result).toEqual({ code: 403, data: { error: "local_broker_required" } });
  }
  expect(f.client.reply).not.toHaveBeenCalled();
});

it("reserves one approved Linq number and verifies its sender through the desktop route without ordering or sending", async () => {
  const pool = new Set([number]);
  const room = { id: "private-chat", is_group: false, is_archived: false, handles: [
    { handle: number, is_me: true, service: "iMessage" }, { handle: peer, is_me: false, service: "iMessage" },
  ] };
  let text = "Old phrase";
  const methods: string[] = [];
  const client = createLinqClient("fixture", pool, async (url, init) => {
    const path = new URL(String(url)).pathname;
    methods.push(init!.method!);
    if (path.endsWith("/phone_numbers")) return Response.json({ phone_numbers: [
      { id: "approved-line", phone_number: number, line_type: "iMessage", line_status: "ACTIVE" },
    ] });
    if (path.endsWith("/chats")) return Response.json({ chats: [room] });
    if (path.endsWith("/private-chat")) return Response.json(room);
    if (path.endsWith("/private-chat/messages")) return Response.json({ messages: [
      { id: "new-proof", chat_id: room.id, is_from_me: false, from: peer, service: "iMessage",
        created_at: new Date().toISOString(), delivery_status: "received", parts: [{ type: "text", value: text }] },
    ] });
    return Response.json({}, { status: 404 });
  });
  const f = await fixture(false, pool, client);
  const input = { ...pair, kind: "dedicated", fallback: true };
  expect((await f.call()).data).toMatchObject({ configured: true, canOrder: false, kind: "dedicated" });
  expect((await f.call(pair)).code).toBe(400);
  expect((await f.call({ ...input, purchase: true })).code).toBe(400);
  expect((await f.call({ ...input, fallback: false })).code).toBe(400);
  expect((await f.call({ ...input, accept: "texting-v3" })).code).toBe(400);
  expect(methods).toHaveLength(0);
  const proof = (await f.call(input)).data.pairing!.phrase;
  expect(proof).toMatch(/^SB-\d{9} ALLOW SMS$/);
  expect((await f.call(input, f.other)).code).toBe(409);
  expect((await f.call({ action: "verify", ...terms })).code).toBe(409);
  text = proof;
  expect((await f.call({ action: "verify", ...terms })).data.linked).toBe(peer);
  const { data } = await f.call({ action: "review", ...terms });
  expect(data.offer?.model).toBe("test");
  expect((await f.call({ action: "start", ...terms, token: data.offer!.token, consent: true })).data.session?.remaining).toBe(20);
  await f.call({ action: "unlink" });
  expect((await f.call()).data.linked).toBeUndefined();
  const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
  try { expect(await f.call(input, f.other)).toMatchObject({ code: 409, data: { error: "inventory" } }); }
  finally { later.mockRestore(); }
  expect(new Set(methods)).toEqual(new Set(["GET"]));
  expect(f.generateText).not.toHaveBeenCalled();
});

it("keeps an anonymous delivery warning for the original task after unlink during dispatch", async () => {
  const f = await fixture();
  await f.arm();
  const original = { ...f.bot };
  const other = f.newTask();
  let release!: () => void;
  const lost = new Promise<void>(resolve => { release = resolve; });
  f.client.reply.mockImplementationOnce(async (_line, _item, _body, _key, _signal, _fallback, beforeSend) => {
    beforeSend?.();
    await lost;
    throw new Error("Lost response");
  });
  f.items.push({ id: "late", from: peer, text: "Hello", spaceId: "chat", at: Date.now() });
  f.wake();
  try {
    await vi.waitFor(() => expect(f.client.reply).toHaveBeenCalledOnce(), { timeout: 4500 });
    expect((await f.call({ action: "unlink" })).code).toBe(200);
  } finally { release(); }
  expect((await f.call({ ...pair, fallback: true }, other)).code).toBe(400);
  const state = (await f.call(undefined, original)).data;
  expect(state.stopped).toBe("uncertain");
  expect(state.linked ?? state.session ?? state.number).toBeUndefined();
  expect((await f.call(undefined, other)).data.stopped).toBeUndefined();
  expect(f.client.reply).toHaveBeenCalledOnce();
}, 10000);

it("keeps a warning after unlink when Linq has accepted a reply without confirming it", async () => {
  const f = await fixture();
  await f.arm();
  f.items.push({ id: "one", from: peer, text: "Hello", spaceId: "chat", at: Date.now() });
  f.wake();
  await vi.waitFor(() => expect(f.client.reply).toHaveBeenCalledOnce(), { timeout: 4500 });
  expect((await f.call()).data.session?.lastReply).toBe("accepted");
  await f.call({ action: "unlink" });
  expect((await f.call()).data.stopped).toBe("uncertain");
  expect(f.client.reply).toHaveBeenCalledOnce();
}, 10000);

it("rejects a superseded review without consuming the current model approval", async () => {
  const f = await fixture();
  const code = (await f.call(pair)).data.pairing!.phrase;
  f.items.push({ id: "proof", spaceId: "chat", at: Date.now(), text: code, from: peer });
  expect((await f.call({ action: "verify", ...terms })).data.linked).toBe(peer);
  const old = (await f.call({ action: "review", ...terms })).data.offer!;
  const latest = (await f.call({ action: "review", ...terms })).data.offer!;
  const start = { action: "start", ...terms, consent: true };
  expect((await f.call({ ...start, token: old.token })).code).toBe(409);
  expect((await f.call({ ...start, token: latest.token })).data.session?.remaining).toBe(20);
  await f.call({ action: "unlink" });
});

it("waits for an occupied desktop thread while continuing to honor STOP", async () => {
  const f = await fixture();
  await f.arm();
  f.busy.mockReturnValue(true);
  f.items.push({ id: "one", from: peer, text: "What next?", spaceId: "chat", at: Date.now() });
  const before = f.client.incoming.mock.calls.length;
  f.wake();
  await vi.waitFor(() => expect(f.client.incoming.mock.calls.length).toBeGreaterThan(before), { timeout: 4500 });
  expect(f.generateText).not.toHaveBeenCalled();
  expect(f.ended()).toBe(false);
  f.items.push({ id: "two", from: peer, text: "STOP", spaceId: "chat", at: Date.now() });
  f.wake();
  await vi.waitFor(() => expect(f.ended()).toBe(true), { timeout: 4500 });
  expect(f.generateText).not.toHaveBeenCalled();
}, 12000);
