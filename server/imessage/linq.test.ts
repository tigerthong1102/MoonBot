import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { lineRegistry } from "./line-registry.ts";
import { lineSession } from "./line-session.ts";
import { createLinqClient } from "./linq.ts";

const number = "+12025550101", resourceId = "test-number-id", space = "chat-direct";
const line = { kind: "dedicated" as const, number, resourceId, revision: resourceId };
const pool = new Set([number]);
const scope = { peer: "owner@example.test", spaceId: space };
const phone = { id: resourceId, phone_number: number, line_type: "iMessage", line_status: "ACTIVE" };
const key = "a".repeat(64);
const json = (body: unknown, status = 200) => Response.json(body, { status });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function fixture(peer = scope.peer) {
  const me = { handle: number, is_me: true, service: "iMessage" };
  const other = { handle: peer, is_me: false, service: "iMessage" };
  const room = { id: space, is_group: false, is_archived: false, handles: [me, other] };
  const at = Date.now();
  const item = { id: "incoming-1", spaceId: space, from: peer, at, text: "What is two plus two?" };
  const row = { id: item.id, chat_id: space, service: "iMessage", created_at: new Date(at).toISOString(),
    is_from_me: false, from_handle: other, from: peer, parts: [{ type: "text", value: item.text }], delivery_status: "received" };
  const sent = { ...row, id: "outgoing-1", is_from_me: true, from: number, from_handle: me,
    parts: [{ type: "text", value: "Four." }], delivery_status: "delivered" };
  const inbox = [row];
  const calls: { url: URL; method: string; body?: unknown }[] = [];
  const read = vi.fn(async (path: string): Promise<Response> => {
    if (path === "/phone_numbers") return json({ phone_numbers: [phone] });
    if (path === "/chats") return json({ chats: [room] });
    if (path === "/chats/" + space) return json(room);
    if (path === "/chats/" + space + "/messages") return json({ messages: inbox });
    if (path === "/messages/" + item.id) return json(row);
    if (path === "/messages/" + sent.id) return json(sent);
    return json({}, 404);
  });
  const send = vi.fn(async () => json({ chat_id: space, message: { id: sent.id, delivery_status: "sent", from_handle: me } }, 202));
  const transport: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.origin !== "https://api.linqapp.com" || !u.pathname.startsWith("/api/partner/v3/") ||
        init?.redirect !== "error" || new Headers(init.headers).get("authorization") !== "Bearer fixture") return json({}, 403);
    calls.push({ url: u, method: init.method!, body: init.body && JSON.parse(String(init.body)) });
    if (init.method === "POST") return send();
    return read(u.pathname.slice("/api/partner/v3".length));
  };
  const client = createLinqClient("fixture", pool, transport);
  const guard = vi.fn();
  const reply = (carrier = false) => client.reply(line, item, "Four.", key, undefined, carrier, guard);
  return { client, transport, room, peer, item, row, sent, inbox, calls, read, send, guard, reply };
}

it.each([undefined, "fixture"])("does not activate Photon, buy numbers or import a previous authorization (%s)", async token => {
  const dir = mkdtempSync(join(tmpdir(), "linq-qa-"));
  const file = join(dir, "texting-lines.sqlite");
  const prior = lineRegistry(file, "project-previous");
  prior.reserve("bot", "dedicated", "", true);
  prior.close();
  vi.stubEnv("OMB_DATA_DIR", dir);
  vi.stubEnv("PHOTON_API_KEY", "old-fixture");
  vi.stubEnv("PHOTON_PROJECT_ID", "project-previous");
  vi.stubEnv("STARTUPBOT_PHOTON_ORDER_FOR", "bot");
  vi.stubEnv("LINQ_API_KEY", token);
  vi.stubEnv("STARTUPBOT_LINQ_POOL", number);
  const f = fixture();
  vi.stubGlobal("fetch", f.transport);
  const { configuredLines } = await import("./managed.ts");
  const service = configuredLines();
  try {
    expect(process.env.PHOTON_API_KEY).toBeUndefined();
    expect(process.env.LINQ_API_KEY).toBeUndefined();
    expect(process.env.STARTUPBOT_LINQ_POOL).toBeUndefined();
    expect(f.calls).toHaveLength(0);
    if (!token) expect(service).toBeUndefined();
    else {
      expect(service?.source).toBe("linq");
      expect(service?.client.provisionDedicated).toBeUndefined();
      expect(service?.orderFor).toBeUndefined();
      expect(service?.registry.get("bot")).toBeUndefined();
      expect(await service!.client.listLines()).toEqual([line]);
      expect(f.calls.map(c => c.method)).toEqual(["GET"]);
    }
    const check = lineRegistry(file, "project-previous");
    try { expect(check.get("bot")?.purchase).toBe(1); } finally { check.close(); }
  } finally {
    service?.registry.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("restricts allocation to explicit active iMessage lines with the same resource ID", async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone, { ...phone, id: "unapproved", phone_number: "+12025550102" }] }));
  expect(await f.client.listLines()).toEqual([line]);
  for (const patch of [{ line_status: "FLAGGED" }, { line_type: "RCS" }, { id: "recycled" }]) {
    f.read.mockResolvedValueOnce(json({ phone_numbers: [{ ...phone, ...patch }] }));
    expect(await f.client.isAssigned(line)).toBe(false);
  }
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone, phone] }));
  await expect(f.client.listLines()).rejects.toThrow("linq_unavailable");
});

it.each(["owner@example.test", "+tag@example.test", "+12025550102"])("pairs only the scoped direct chat and polls exactly one answer for %s", async peer => {
  vi.useFakeTimers();
  const f = fixture(peer);
  expect(await f.client.incoming(line, f.item.at, undefined, { peer })).toEqual([f.item]);
  const query = f.calls.find(c => c.url.pathname.endsWith("/chats"))!.url.searchParams;
  expect(Object.fromEntries(query)).toEqual({ from: number, to: peer, limit: "50" });
  f.inbox.push(f.row, { ...f.row, id: "sms-message", service: "SMS" }, { ...f.row, id: "wrong-peer", from: "other@example.test" });
  const generate = vi.fn(async () => "Four.");
  const finished = vi.fn();
  const session = lineSession(f.client, { line, peer, space, fallback: peer === "+12025550102" }, "fixture", "local", () => true, generate, finished);
  try {
    await vi.advanceTimersByTimeAsync(2500);
    expect(generate).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledOnce();
    const writes = f.calls.filter(c => c.method === "POST");
    expect(writes[0]!.url.pathname).toBe("/api/partner/v3/chats/chat-direct/messages");
    expect(writes[0]!.body).toEqual({ message: { parts: [{ type: "text", value: "Four." }], idempotency_key: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    expect(session.status.lastReply).toBe("accepted");
    await vi.advanceTimersByTimeAsync(5000);
    expect(session.status.lastReply).toBe("delivered");
    f.inbox.unshift({ ...f.row, id: "opt-out-now", parts: [{ type: "text", value: "STOP" }] });
    await vi.advanceTimersByTimeAsync(2500);
    expect(finished).toHaveBeenCalledExactlyOnceWith("ended");
    expect(f.send).toHaveBeenCalledOnce();
    expect(generate).toHaveBeenCalledOnce();
    expect(session.status.remaining).toBe(19);
  } finally { session.stop(); }
});

it("halves idle reads after a minute and keeps active STOP checks on cadence", async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.inbox.length = 0;
  const model = vi.fn(async () => "Four.");
  const ended = vi.fn();
  const session = lineSession(f.client, { line, peer: f.peer, space, fallback: false }, "local", "fixture", () => true, model, ended);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.calls).toHaveLength(24 * 3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.calls).toHaveLength((24 + 12) * 3);
    expect(model).not.toHaveBeenCalled();
    f.row.created_at = new Date().toISOString();
    f.inbox.push(f.row);
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.send).toHaveBeenCalledOnce();
    f.inbox.unshift({ ...f.row, id: "stop-while-active", parts: [{ type: "text", value: "STOP" }] });
    await vi.advanceTimersByTimeAsync(2500);
    expect(ended).toHaveBeenCalledExactlyOnceWith("ended");
    expect(model).toHaveBeenCalledOnce();
  } finally { session.stop(); }
});

it("never searches unscoped history, opens groups or guesses between two chats", async () => {
  const f = fixture();
  await expect(f.client.incoming(line, 0)).rejects.toThrow("linq_unavailable");
  expect(f.calls).toHaveLength(0);
  f.room.is_group = true;
  expect(await f.client.incoming(line, 0, undefined, { peer: f.peer })).toEqual([]);
  await expect(f.client.incoming(line, 0, undefined, scope)).rejects.toThrow("linq_unavailable");
  f.room.is_group = false;
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone] })).mockResolvedValueOnce(json({ chats: [f.room, { ...f.room, id: "ambiguous" }] }));
  await expect(f.client.incoming(line, 0, undefined, { peer: f.peer })).rejects.toThrow("linq_unavailable");
  expect(f.calls.filter(c => c.url.pathname.includes("/messages"))).toHaveLength(0);
});

it("blocks carrier fallback without consent and revalidates a changed conversation before dispatch", async () => {
  const f = fixture("+12025550102");
  await expect(f.reply()).rejects.toThrow("linq_unavailable");
  expect(f.calls).toHaveLength(0);
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone] })).mockResolvedValueOnce(json(f.room));
  f.room.handles[1]!.handle = "+12025550103";
  await expect(f.reply(true)).rejects.toThrow("linq_unavailable");
  expect(f.guard).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it("rejects an edited source, cross-chat result and foreign receipt", async () => {
  const f = fixture();
  f.row.parts[0]!.value = "Changed";
  await expect(f.reply()).rejects.toThrow("linq_unavailable");
  f.row.chat_id = "wrong-room";
  await expect(f.client.incoming(line, 0, undefined, scope)).rejects.toThrow("linq_unavailable");
  f.sent.from = "+12025550103";
  await expect(f.client.delivery(line, scope.peer, space, f.sent.id, new AbortController().signal, false)).rejects.toThrow("linq_unavailable");
  expect(f.send).not.toHaveBeenCalled();
});

it("retries a transient read once, never retries an ambiguous write and never leaks provider diagnostics", async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce(json({}, 503));
  expect(await f.client.listLines()).toEqual([line]);
  expect(f.read).toHaveBeenCalledTimes(2);
  f.send.mockRejectedValueOnce(new Error("private diagnostics"));
  await expect(f.reply()).rejects.toThrow(/^linq_unavailable$/);
  expect(f.guard).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledOnce();
});

it("fails closed on incomplete or contradictory pages, redirection, throttling and unsafe paths", async () => {
  const f = fixture();
  const beforePages = () => f.read.mockResolvedValueOnce(json({ phone_numbers: [phone] })).mockResolvedValueOnce(json(f.room));
  beforePages().mockResolvedValueOnce(json({ messages: [f.row], next_cursor: "continue" }))
    .mockResolvedValueOnce(json({ messages: [{ ...f.row, parts: [{ type: "text", value: "Changed" }] }] }));
  await expect(f.client.incoming(line, 0, undefined, scope)).rejects.toThrow("linq_unavailable");
  expect(f.calls.at(-1)!.url.searchParams.get("cursor")).toBe("continue");
  for (const status of [302, 401, 429]) {
    f.read.mockResolvedValueOnce(json({}, status));
    await expect(f.client.listLines()).rejects.toThrow("linq_unavailable");
  }
  await expect(f.client.incoming(line, 0, undefined, { ...scope, spaceId: "../unsafe" })).rejects.toThrow("linq_unavailable");
  expect(f.calls.some(c => c.url.pathname.includes("unsafe"))).toBe(false);
});

it("keeps recovered and pre-session messages out of pairing and the model but respects a recovered STOP", async () => {
  const f = fixture();
  const late = { ...f.row, sent_at: new Date(f.item.at - 90_000).toISOString() };
  const recovered = { ...f.row, reconciled_at: new Date(f.item.at).toISOString() };
  const stop = { ...recovered, id: "recovered-stop", parts: [{ type: "text", value: "STOP" }] };
  const proof = { ...recovered, id: "old-proof", parts: [{ type: "text", value: "SB-123456789" }] };
  f.inbox.splice(0, 1, late, { ...recovered, id: "recovered-question" }, proof, stop);
  expect(await f.client.incoming(line, f.item.at, undefined, scope)).toEqual([{ ...f.item, id: stop.id, text: "STOP" }]);
  Object.assign(f.row, recovered);
  await expect(f.reply()).rejects.toThrow("linq_unavailable");
  expect(f.send).not.toHaveBeenCalled();
});

it.each(["iMessage", "SMS", "RCS"])("recognizes a direct opt-out over %s before sending a queued reply", async service => {
  vi.useFakeTimers();
  const f = fixture("+12025550102");
  const generate = vi.fn(async () => {
    const parts = [{ type: "text", value: "STOP" }];
    if (service === "iMessage") parts.unshift({ type: "attachment", value: "ignored" });
    f.inbox.unshift({ ...f.row, id: "stop-carrier", service, from_handle: { ...f.row.from_handle, service }, parts });
    return "Four.";
  });
  const finished = vi.fn();
  const session = lineSession(f.client, { line, peer: f.peer, space, fallback: true }, "fixture", "local", () => true, generate, finished);
  try {
    await session.poll();
    await session.poll();
    expect(generate).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
    expect(finished).toHaveBeenCalledExactlyOnceWith("ended");
  } finally { session.stop(); }
});

it("ignores carrier prompts, mixed content and opt-outs from unrelated senders", async () => {
  const f = fixture("+12025550102");
  const parts = [{ type: "text", value: "STOP" }];
  f.inbox.push({ ...f.row, id: "carrier-message", service: "SMS" },
    { ...f.row, id: "carrier-proof", service: "RCS", parts: [{ type: "text", value: "SB-123456789 ALLOW SMS" }] },
    { ...f.row, id: "mixed-question", parts: [...f.row.parts, { type: "attachment", value: "ignored" }] },
    { ...f.row, id: "wrong-sender", from: "+12025550103", parts },
    { ...f.row, id: "own-message", is_from_me: true, parts },
    { ...f.row, id: "wrong-service", from_handle: { ...f.row.from_handle, service: "SMS" } });
  expect(await f.client.incoming(line, f.item.at, undefined, { peer: f.peer, spaceId: space })).toEqual([f.item]);
});

it.each(["OPT OUT", "Opt-Out", "optout", "UNSUBSCRIBE", "QUIT", "CANCEL", "END"])("ends before any AI prompt when %s precedes a later question", async word => {
  vi.useFakeTimers();
  const f = fixture();
  f.inbox.unshift({ ...f.row, id: "stop-message", parts: [{ type: "text", value: word }] });
  const generate = vi.fn(async () => "Four.");
  const finished = vi.fn();
  const session = lineSession(f.client, { line, peer: f.peer, space, fallback: false }, "fixture", "local", () => true, generate, finished);
  try {
    await session.poll();
    expect(finished).toHaveBeenCalledExactlyOnceWith("ended");
    expect(generate).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  } finally { session.stop(); }
});

it("rejects a carrier receipt for a leading-plus email even if fallback was requested", async () => {
  const f = fixture("+tag@example.test");
  f.sent.service = "SMS";
  await expect(f.client.delivery(line, f.peer, space, f.sent.id, new AbortController().signal, true)).rejects.toThrow("linq_unavailable");
});

it("requires the actual transport and authoritative receipt, even when old delivered flags are set", async () => {
  const f = fixture();
  const read = (patch: object) => {
    Object.assign(f.sent, patch);
    return f.client.delivery(line, scope.peer, space, f.sent.id, new AbortController().signal, false);
  };
  expect(await read({ service: null, delivery_status: "queued" })).toBe("accepted");
  expect(await read({ service: "iMessage", delivery_status: "sent", is_delivered: true })).toBe("accepted");
  await expect(read({ service: null, delivery_status: "delivered" })).rejects.toThrow("linq_unavailable");
  await expect(read({ service: "RCS" })).rejects.toThrow("linq_unavailable");
  await expect(read({ service: "iMessage", delivery_status: undefined })).rejects.toThrow("linq_unavailable");
  expect(await read({ delivery_status: "failed" })).toBe("failed");
});

it("checks the verified inbox for STOP after the last source lookup and before dispatch", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const read = f.read.getMockImplementation()!;
  f.read.mockImplementation(async path => {
    const result = await read(path);
    if (path === "/messages/" + f.item.id) f.inbox.unshift({ ...f.row, id: "stop-1234", parts: [{ type: "text", value: "STOP" }] });
    return result;
  });
  const model = vi.fn(async () => "Four.");
  const ended = vi.fn();
  const session = lineSession(f.client, { line, peer: f.peer, space, fallback: false }, "local", "fixture", () => true, model, ended);
  try {
    await session.poll();
    expect(model).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
    expect(ended).toHaveBeenCalledExactlyOnceWith("ended");
  } finally { session.stop(); }
});

it.each([1, 2])("honors STOP seen on page %i even if the next snapshot no longer contains it", async page => {
  vi.useFakeTimers();
  const f = fixture();
  const stop = { ...f.row, id: "removed-stop", parts: [{ type: "text", value: "STOP" }] };
  const first = page === 1 ? [stop, f.row] : [f.row];
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone] })).mockResolvedValueOnce(json(f.room))
    .mockResolvedValueOnce(json({ messages: first, next_cursor: "more" }))
    .mockResolvedValueOnce(json({ messages: page === 2 ? [stop] : [] }));
  // Subsequent reads would return the original question alone.
  const model = vi.fn(async () => "Four.");
  const ended = vi.fn();
  const session = lineSession(f.client, { line, peer: f.peer, space, fallback: false }, "local", "fixture", () => true, model, ended);
  try {
    await session.poll();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ended).toHaveBeenCalledExactlyOnceWith("ended");
    expect(model).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.calls.filter(c => c.url.pathname.endsWith("/messages"))).toHaveLength(page);
  } finally { session.stop(); }
});

it("fails closed if STOP reaches the newest page during pagination", async () => {
  const f = fixture();
  const head = { ...f.row, id: "photo-100", parts: [{ type: "attachment" }] };
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone] })).mockResolvedValueOnce(json(f.room))
    .mockResolvedValueOnce(json({ messages: [head], next_cursor: "more" }))
    .mockResolvedValueOnce(json({ messages: [f.row] }));
  f.inbox.unshift({ ...f.row, id: "opt-out-now", parts: [{ type: "text", value: "STOP" }] });
  expect(await f.client.incoming(line, f.item.at, undefined, scope)).toEqual([{ ...f.item, id: "opt-out-now", text: "STOP" }]);
  expect(f.calls.at(-1)!.url.searchParams.has("cursor")).toBe(false);
  expect(f.send).not.toHaveBeenCalled();
});

it("rejects conflicting text on an otherwise matching delivery receipt", async () => {
  const f = fixture();
  await expect(f.client.delivery(line, scope.peer, space, f.sent.id, new AbortController().signal, false, "Other turn"))
    .rejects.toThrow("linq_unavailable");
});

it.each([true, false])("reconciles a moving paginated inbox without repeating an answer, metadata only=%s", async metadata => {
  const f = fixture();
  const next = { ...f.row, id: "next-question", parts: [{ type: "text", value: "Another?" }] };
  if (!metadata) f.inbox.push(next);
  f.read.mockResolvedValueOnce(json({ phone_numbers: [phone] })).mockResolvedValueOnce(json(f.room))
    .mockResolvedValueOnce(json({ messages: [{ ...f.row, is_read: false }], next_cursor: "more" }))
    .mockResolvedValueOnce(json({ messages: [] }));
  const items = await f.client.incoming(line, f.item.at, undefined, scope);
  expect(items.map(item => item.id)).toEqual(metadata ? [f.item.id] : [f.item.id, next.id]);
  expect(f.calls.filter(c => c.url.pathname.endsWith("/messages"))).toHaveLength(metadata ? 3 : 4);
  expect(f.send).not.toHaveBeenCalled();
});

it("distinguishes a restricted inventory key from an empty pool without disclosing provider details", async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce(json({ message: "Private details" }, 403));
  await expect(f.client.listLines()).rejects.toThrow(/^linq_inventory_denied$/);
  expect(f.read).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
});
