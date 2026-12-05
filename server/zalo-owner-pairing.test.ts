import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloOwnerPairing } from "./zalo-owner-pairing.ts";

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:");
  const session = new AbortController();
  let now = Date.now(), enabled = true, code = "", mode = "challenge", calls: string[] = [];
  const request: typeof fetch = async input => {
    const method = new URL(String(input)).pathname.split("/").pop()!; calls.push(method);
    if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
    if (method === "getWebhookInfo") return mode === "webhook-404" ? Response.json({ ok: false, error_code: 404, description: "Not Found" }) :
      mode === "webhook" ? Response.json({ ok: true, result: { url: "https://example.test/hook" } }) :
      Response.json({ ok: true, result: { url: "" } });
    if (method === "getUpdates") {
      if (mode === "lost-update") throw new Error("connection lost");
      if (mode === "ambiguous-timeout") return Response.json({ ok: false, error_code: 408, result: { unexpected: true } }, { status: 408 });
      if (mode === "malformed") return Response.json({ ok: true, result: { event_name: "message.text.received" } });
      return Response.json({ ok: true, result: { event_name: "message.text.received", message: {
        message_id: "message-1", date: ++now, from: { id: "owner", is_bot: false },
        chat: { id: "owner-chat", chat_type: "PRIVATE" }, text: mode === "unexpected" ? "unrelated" : code,
      } } });
    }
    throw new Error("unexpected request");
  };
  const pairing = createZaloOwnerPairing({ db, request, now: () => now, allowed: () => enabled, sessionSignal: () => session.signal, sessionExpires: () => now + 300_000,
    token: (connection, account) => enabled && connection === "connection" && account === "bot" ? "1:fixture" : undefined });
  return { db, pairing, calls, setCode: (value: string) => { code = value; }, setMode: (value: string) => { mode = value; },
    disable: () => { enabled = false; }, session };
}

it("pairs only the chat that proves the one-time challenge and is confirmed by the owner", async () => {
  const f = fixture();
  try {
    expect(f.pairing.begin("connection", "bot", { dedicatedBot: false, supervised: true })).toEqual({ state: "unavailable" });
    expect(f.calls).toEqual([]);
    const begin = f.pairing.begin("connection", "bot", { dedicatedBot: true, supervised: true });
    expect(begin.state).toBe("waiting");
    if (begin.state !== "waiting") return;
    f.setCode(begin.code);
    const candidate = await f.pairing.check(begin.id, new AbortController().signal);
    expect(candidate).toMatchObject({ state: "candidate", accountId: "bot", senderId: "owner", conversationId: "owner-chat" });
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM zalo_events").get()?.n).toBe(0);
    expect(f.pairing.approve(begin.id, "other", "owner-chat", 1)).toEqual({ state: "unavailable" });
    const paired = f.pairing.approve(begin.id, "owner", "owner-chat", 1);
    expect(paired).toMatchObject({ state: "paired", accountId: "bot" });
    if (paired.state !== "paired") return;
    expect(createZaloInbox(f.db).grant(paired.grantId)).toMatchObject({ accountId: "bot", senderId: "owner", conversationId: "owner-chat" });
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM zalo_poll_leases").get()?.n).toBe(0);
    expect(f.calls).toEqual(["getMe", "getWebhookInfo", "getUpdates"]);
  } finally { f.db.close(); }
});

it.each(["unexpected", "malformed", "webhook", "webhook-404", "disabled", "lost-update", "ambiguous-timeout"])("stops without creating a grant when %s occurs", async mode => {
  const f = fixture();
  try {
    const begin = f.pairing.begin("connection", "bot", { dedicatedBot: true, supervised: true });
    if (begin.state !== "waiting") throw new Error("fixture failed");
    f.setCode(begin.code);
    if (mode === "disabled") f.disable(); else f.setMode(mode);
    const result = await f.pairing.check(begin.id, new AbortController().signal);
    expect(result.state).toBe(mode === "unexpected" || mode === "malformed" ? "unexpected" : ["lost-update", "ambiguous-timeout"].includes(mode) ? "receipt-unknown" : "unavailable");
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM zalo_grants").get()?.n).toBe(0);
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM zalo_poll_leases").get()?.n).toBe(["lost-update", "ambiguous-timeout"].includes(mode) ? 1 : 0);
    if (mode === "webhook" || mode === "webhook-404" || mode === "disabled") expect(f.calls).not.toContain("getUpdates");
  } finally { f.db.close(); }
});

it("does not compete with another poll or replace an existing grant", () => {
  const f = fixture();
  try {
    const inbox = createZaloInbox(f.db);
    const grant = inbox.enroll({ adapter: "official", accountId: "bot", conversationType: "direct", senderId: "owner", conversationId: "chat", retentionDays: 1 });
    expect(f.pairing.begin("connection", "bot", { dedicatedBot: true, supervised: true })).toEqual({ state: "unavailable" });
    inbox.revoke(grant);
    const begin = f.pairing.begin("connection", "bot", { dedicatedBot: true, supervised: true });
    expect(begin.state).toBe("waiting");
    const other = createZaloOwnerPairing({ db: f.db, allowed: () => true, token: () => "1:fixture", sessionSignal: () => f.session.signal, sessionExpires: () => Date.now() + 300_000 });
    expect(other.begin("connection", "bot", { dedicatedBot: true, supervised: true })).toEqual({ state: "unavailable" });
    if (begin.state === "waiting") f.pairing.cancel(begin.id);
  } finally { f.db.close(); }
});

it("does not promise a challenge beyond the QR session lifetime", () => {
  const db = new DatabaseSync(":memory:"), session = new AbortController();
  const now = Date.now(), deadline = now + 4_000;
  try {
    const pairing = createZaloOwnerPairing({ db, now: () => now, allowed: () => true, token: () => "1:fixture",
      sessionSignal: () => session.signal, sessionExpires: () => deadline });
    const begin = pairing.begin("connection", "bot", { dedicatedBot: true, supervised: true });
    expect(begin).toMatchObject({ state: "waiting", expires: deadline });
    if (begin.state === "waiting") pairing.cancel(begin.id);
  } finally { db.close(); }
});

it("aborts an in-flight poll and releases its lease when the QR session ends", async () => {
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT", "1");
  const db = new DatabaseSync(":memory:"), session = new AbortController();
  let started!: () => void;
  const polling = new Promise<void>(resolve => { started = resolve; });
  let aborted = false;
  const request: typeof fetch = async (input, init) => {
    const method = new URL(String(input)).pathname.split("/").pop();
    if (method === "getMe") return Response.json({ ok: true, result: { id: "bot" } });
    if (method === "getWebhookInfo") return Response.json({ ok: true, result: { url: "" } });
    if (method === "getUpdates") return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => { aborted = true; reject(new Error("cancelled")); }, { once: true });
      started();
    });
    throw new Error("unexpected request");
  };
  try {
    const pairing = createZaloOwnerPairing({ db, allowed: () => true, token: () => "1:fixture", sessionSignal: () => session.signal, sessionExpires: () => Date.now() + 300_000, request });
    const begin = pairing.begin("connection", "bot", { dedicatedBot: true, supervised: true });
    if (begin.state !== "waiting") throw new Error("fixture failed");
    const pending = pairing.check(begin.id, new AbortController().signal);
    await polling;
    expect(pairing.status(begin.id)).toEqual({ state: "listening", id: begin.id });
    session.abort();
    expect((await pending).state).toBe("receipt-unknown");
    expect(aborted).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_poll_leases").get()?.n).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM zalo_grants").get()?.n).toBe(0);
    const replacement = new AbortController();
    const other = createZaloOwnerPairing({ db, allowed: () => true, token: () => "1:fixture", sessionSignal: () => replacement.signal,
      sessionExpires: () => Date.now() + 300_000, request });
    expect(other.begin("replacement", "bot", { dedicatedBot: true, supervised: true })).toEqual({ state: "unavailable" });
  } finally { db.close(); }
});
