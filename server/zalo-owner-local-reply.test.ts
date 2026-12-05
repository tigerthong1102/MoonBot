import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloWebhookPilot } from "./zalo-webhook.ts";
import { createZaloOwnerLocalReply } from "./zalo-owner-local-reply.ts";
import { isZaloLocalModel } from "./zalo-owner-local-model.ts";

afterEach(() => vi.unstubAllEnvs());
const overflow = () => Response.json({ error: "request exceeds the available context size" }, { status: 400 });
const isProbe = (init?: RequestInit) => String(JSON.parse(String(init?.body)).prompt).startsWith("synthetic ");

it("accepts installed namespaced model names without allowing malformed identifiers", () => {
  for (const value of ["llama3.2:3b", "vietnamese-model:latest"]) expect(isZaloLocalModel(value)).toBe(true);
  for (const value of ["", "/model", "company/vietnamese-model:latest", "company//model", "company/../model", "model:tag:extra", "a".repeat(129)]) expect(isZaloLocalModel(value)).toBe(false);
});

function fixture(polling = false) {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  let now = Date.now(), enabled = true;
  const scope = { accountId: "bot", senderId: "owner", conversationId: "chat", conversationType: "direct" as const, adapter: "official" as const };
  const pilot = createZaloWebhookPilot(db, () => now);
  const endpoint = polling ? undefined : pilot.register(scope.accountId);
  const inbox = createZaloInbox(db, () => now);
  const grantId = inbox.enroll({ ...scope, retentionDays: 1 });
  if (endpoint) db.prepare("UPDATE zalo_webhook_endpoints SET grantId=? WHERE endpoint=?").run(grantId, endpoint.endpoint);
  inbox.accept({ ...scope, direction: "incoming", timestamp: ++now, messageId: "m1", text: "Xin chào" }, grantId);
  const localRequest = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => isProbe(init) ? overflow() :
    Response.json({ response: "Chào bạn!", done: true, done_reason: "stop" }));
  const zaloRequest = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (String(input).endsWith("/getMe")) return Response.json({ ok: true, result: { id: "bot" } });
    if (String(input).endsWith("/getWebhookInfo")) return Response.json({ ok: true, result: { url: "" } });
    return Response.json({ ok: true, result: { message_id: "receipt" } });
  });
  const create = (owner = { senderId: "owner", conversationId: "chat" }) => createZaloOwnerLocalReply({
    db, accountId: "bot", owner, allowed: () => enabled, model: "local-fixture", now: () => now, localRequest, zaloRequest,
    ...(polling ? { pollingGrantId: grantId } : {}),
    startLocalServer: async () => ({ url: "http://127.0.0.1:1234/api/generate", async close() {} }),
  });
  return { db, pilot, endpoint, localRequest, zaloRequest, create, key: { grantId, sourceId: "m1" }, disable: () => { enabled = false; } };
}

it("only replies once to the bound owner through local inference and the existing send ledger", async () => {
  const f = fixture();
  try {
    const runtime = f.create(), signal = new AbortController().signal;
    expect(await runtime.replyOnce(f.key, "1:fixture", signal)).toEqual({ status: "acknowledged", receiptId: "receipt" });
    expect(await runtime.replyOnce(f.key, "1:fixture", signal)).toEqual({ status: "busy" });
    expect(await f.create().replyOnce(f.key, "1:fixture", signal)).toEqual({ status: "already-replied", receiptId: "receipt" });
    expect(f.localRequest).toHaveBeenCalledTimes(2);
    expect(String(f.localRequest.mock.calls[1][0])).toBe("http://127.0.0.1:1234/api/generate");
    expect(JSON.parse(String(f.localRequest.mock.calls[1][1]?.body))).toMatchObject({ truncate: false, shift: false });
    expect(f.zaloRequest).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(f.zaloRequest.mock.calls.at(-1)?.[1]?.body))).toEqual({ chat_id: "chat", text: "Chào bạn!" });
  } finally { f.db.close(); }
});

it("replies to a specifically authorized polling grant without requiring a webhook", async () => {
  const f = fixture(true);
  try {
    expect(await f.create().replyOnce(f.key, "1:fixture", new AbortController().signal))
      .toEqual({ status: "acknowledged", receiptId: "receipt" });
    expect(JSON.parse(String(f.zaloRequest.mock.calls.at(-1)?.[1]?.body))).toEqual({ chat_id: "chat", text: "Chào bạn!" });
  } finally { f.db.close(); }
});

it("stops a polling reply if a webhook is registered during drafting", async () => {
  const f = fixture(true);
  try {
    f.localRequest.mockImplementation(async (_input, init) => {
      if (isProbe(init)) return overflow();
      f.db.prepare("INSERT INTO zalo_webhook_endpoints(endpoint,accountId,secretHash) VALUES(?,?,?)")
        .run("replacement", "bot", Buffer.alloc(32));
      return Response.json({ response: "Chào bạn!", done: true, done_reason: "stop" });
    });
    expect((await f.create().replyOnce(f.key, "1:fixture", new AbortController().signal)).status).toBe("changed");
    expect(f.zaloRequest).not.toHaveBeenCalled();
  } finally { f.db.close(); }
});

it("does not expose another sender to the local model or the provider", async () => {
  const f = fixture();
  try {
    expect(await f.create({ senderId: "other", conversationId: "chat" }).replyOnce(f.key, "1:fixture", new AbortController().signal))
      .toEqual({ status: "source-unavailable" });
    expect(f.localRequest).not.toHaveBeenCalled();
    expect(f.zaloRequest).not.toHaveBeenCalled();
  } finally { f.db.close(); }
});

it("does not pass the private message to a model server that cannot prove truncation is disabled", async () => {
  const f = fixture();
  try {
    f.localRequest.mockResolvedValue(Response.json({ response: "truncated", done: true, done_reason: "stop" }));
    expect(await f.create().replyOnce(f.key, "1:fixture", new AbortController().signal)).toEqual({ status: "draft-unavailable" });
    expect(f.localRequest).toHaveBeenCalledOnce();
    expect(String(f.localRequest.mock.calls[0][1]?.body)).not.toContain("Xin chào");
    expect(f.zaloRequest).not.toHaveBeenCalled();
  } finally { f.db.close(); }
});

it.each(["revoke", "disable", "source-changed"])("does not pass a private message to the model after %s during its probe", async condition => {
  const f = fixture();
  try {
    f.localRequest.mockImplementation(async () => {
      if (condition === "revoke") f.pilot.remove(f.endpoint!.endpoint);
      if (condition === "disable") f.disable();
      if (condition === "source-changed") f.db.prepare("UPDATE zalo_events SET text=?").run("changed");
      return overflow();
    });
    expect(await f.create().replyOnce(f.key, "1:fixture", new AbortController().signal)).toEqual({ status: "draft-unavailable" });
    expect(f.localRequest).toHaveBeenCalledOnce();
    expect(String(f.localRequest.mock.calls[0][1]?.body)).not.toContain("Xin chào");
    expect(f.zaloRequest).not.toHaveBeenCalled();
  } finally { f.db.close(); }
});

it("accepts a short reply with bounded model context metadata larger than 16 KiB", async () => {
  const f = fixture();
  try {
    f.localRequest.mockImplementation(async (_input, init) => isProbe(init) ? overflow() :
      Response.json({ response: "Chào bạn!", done: true, done_reason: "stop", context: Array(5000).fill(128001) }));
    expect((await f.create().replyOnce(f.key, "1:fixture", new AbortController().signal)).status).toBe("acknowledged");
  } finally { f.db.close(); }
});

it.each(["revoke", "disable", "source-changed", "invalid-output", "truncated", "context-overflow", "oversized-output"])("does not send if %s occurs while drafting", async condition => {
  const f = fixture();
  try {
    f.localRequest.mockImplementation(async (_input, init) => {
      if (isProbe(init)) return overflow();
      if (condition === "revoke") f.pilot.remove(f.endpoint!.endpoint);
      if (condition === "disable") f.disable();
      if (condition === "source-changed") f.db.prepare("UPDATE zalo_events SET text=?").run("changed");
      if (condition === "context-overflow") return Response.json({ error: "prompt exceeds context" }, { status: 400 });
      if (condition === "oversized-output") return new Response("x".repeat(262_145));
      return Response.json({ response: condition === "invalid-output" ? "\u202etest" : "Chào bạn!", done: true,
        done_reason: condition === "truncated" ? "length" : "stop" });
    });
    const result = await f.create().replyOnce(f.key, "1:fixture", new AbortController().signal);
    expect(result.status).not.toBe("acknowledged");
    expect(f.zaloRequest).not.toHaveBeenCalled();
  } finally { f.db.close(); }
});

it("holds the bot after an uncertain provider outcome, including across runtime instances", async () => {
  const f = fixture();
  try {
    f.zaloRequest.mockImplementation(async input => {
      if (String(input).endsWith("/getMe")) return Response.json({ ok: true, result: { id: "bot" } });
      throw new Error("lost provider receipt");
    });
    const signal = new AbortController().signal;
    expect(await f.create().replyOnce(f.key, "1:fixture", signal)).toEqual({ status: "unknown" });
    expect(await f.create().replyOnce(f.key, "1:fixture", signal)).toEqual({ status: "unknown" });
    expect(f.zaloRequest).toHaveBeenCalledTimes(2);
  } finally { f.db.close(); }
});
