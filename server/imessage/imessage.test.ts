import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMessageLink } from "./link.ts";
import { normalizeIMessageAddress, botContact, responseTimes } from "../../shared/imessage.ts";
import { messagesInbox, messageText } from "./inbox.ts";
import { createTexting, messageReply } from "./session.ts";
import type { Messages } from "./messages.ts";

const anna = "anna@example.test", bo = "+12025550123";
const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); vi.useRealTimers(); });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "startupbot-imessage-"));
  const file = join(dir, "chat.db");
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE chat (guid TEXT, display_name TEXT, chat_identifier TEXT, service_name TEXT);
    CREATE TABLE handle (id TEXT);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, PRIMARY KEY(message_id, chat_id)) WITHOUT ROWID;
    CREATE TABLE message (guid TEXT, text TEXT, attributedBody BLOB, handle_id INTEGER, is_from_me INTEGER, is_read INTEGER DEFAULT 0,
      destination_caller_id TEXT DEFAULT 'bot@example.test', account_guid TEXT, date INTEGER, service TEXT, item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, date_retracted INTEGER DEFAULT 0);
    INSERT INTO handle VALUES ('anna@example.test'), ('+12025550123'), ('other@example.test');
    INSERT INTO chat VALUES ('any;-;anna@example.test', NULL,'anna@example.test','any'), ('iMessage;+;chat8','Lunch plans','chat8','iMessage');
    INSERT INTO chat_handle_join VALUES (1,1),(2,1),(2,2);
  `);
  function add(chat: number, text: string, from = 1, at = Date.now()) {
    const row = Number(db.prepare(`INSERT INTO message (guid,text,handle_id,is_from_me,date,service)
      VALUES (lower(hex(randomblob(16))),?,?,?,?, 'iMessage')`).run(text, from, from ? 0 : 1, BigInt(at - Date.UTC(2001,0,1))*1_000_000n).lastInsertRowid);
    db.prepare("INSERT INTO chat_message_join VALUES (?,?)").run(chat, row);
    return row;
  }
  add(1, "Private old DM");
  add(2, "@StartupBot old group message");
  const inbox = messagesInbox(file);
  const direct = inbox.recent().find(t => !t.chat.group)!;
  const group = inbox.recent().find(t => t.chat.group)!;
  const send = vi.fn<Messages["send"]>(async () => {});
  const check = vi.fn<Messages["check"]>(async () => {});
  const binding = { destination: "bot@example.test", model: "fixture", provider: "local", bot: "fixture", valid: vi.fn(() => true),
    reply: vi.fn(async (_question: string, _signal: AbortSignal, guard: () => void) => { guard(); return "Saturday"; }) };
  const texting = createTexting(inbox, { send, check, authorize: vi.fn() });
  cleanup.push(() => { texting.stop(); db.close(); rmSync(dir, { recursive: true }); });
  return { db, add, inbox, direct, group, send, check, binding, texting };
}

describe("Mac Messages · synthetic WAL", () => {
  it("sends just the answer and ignores the outgoing copy in the direct conversation", async () => {
    const { texting, direct, binding, add, send } = fixture();
    binding.reply.mockResolvedValueOnce("StartupBot · Paris");
    texting.start(direct, "account", binding);
    add(1, "What is the capital of France?");
    await texting.poll();
    expect(send).toHaveBeenCalledWith(direct, "account", "Paris", expect.any(AbortSignal));
    add(1, "Paris", 0);
    await texting.poll();
    expect(binding.reply).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it("keeps meaningful names but never turns an AI label into a control message", () => {
    expect(messageReply("StartupBot: Paris")).toBe("Paris");
    expect(messageReply("Paris\n— StartupBot")).toBe("Paris");
    expect(messageReply("StartupBot · Paris\n\n- StartupBot")).toBe("Paris");
    expect(messageReply("Try these tools:\n- StartupBot\n- Notes")).toContain("- StartupBot");
    expect(messageReply("Try these tools:\n- Notes\n- StartupBot")).toContain("- StartupBot");
    expect(messageReply("Try this tool:\n- StartupBot")).toBe("Try this tool:\n- StartupBot");
    expect(messageReply("- Plan A\n- Plan B\n\n— StartupBot")).toBe("- Plan A\n- Plan B");
    expect(messageReply("StartupBot")).toBe("StartupBot");
    expect(() => messageReply("STOP\n— StartupBot")).toThrow("invalid_reply");
    expect(messageReply("Try StartupBot tomorrow.")).toBe("Try StartupBot tomorrow.");
    for (const text of ["StartupBot · ", "StartupBot · STOP", "START", "@StartupBot hello", "SB-123456789"]) {
      expect(() => messageReply(text)).toThrow("invalid_reply");
    }
  });

  it.each(["", "StartupBot · "])("consumes START after a code was sent, including legacy codes (%s)", prefix => {
    const { inbox, add } = fixture();
    add(1, "START");
    add(1, prefix + "SB-123456789 · 5 min. Do not share this code.", 0);
    const links = createMessageLink(inbox);
    const grant = links.begin("a", "thread", anna, "bot@example.test", true)!;
    expect(links.outbound(grant)).toBeUndefined();
  });

  it("picks up a commit between the initial cursor and subscribing to the WAL", async () => {
    vi.useFakeTimers();
    const { inbox, texting, direct, binding, add, send } = fixture();
    const subscribe = inbox.listen;
    inbox.listen = (wake, signal) => {
      add(1, "First message");
      subscribe(wake, signal);
    };
    texting.start(direct, "account", binding);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledOnce();
    expect(binding.reply.mock.calls[0]![0]).toContain("First message");
    await texting.poll();
    expect(send).toHaveBeenCalledOnce();
  });

  it("wakes on WAL changes without touching any UI or sending twice", async () => {
    const { texting, direct, binding, add, send, db } = fixture();
    texting.start(direct, "account", binding);
    const samples: number[] = [];
    for (let n = 1; n <= 5; n++) {
      const start = performance.now();
      add(1, "Latency sample " + n);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(n), { interval: 10, timeout: 3000 });
      samples.push(Math.round(performance.now() - start));
    }
    expect(texting.state().session?.lastSubmitted).toBe(true);
    texting.stop();
    await texting.poll();
    expect(send).toHaveBeenCalledTimes(5);
    expect(db.prepare("SELECT SUM(is_read) AS n FROM message").get()?.n).toBe(0);
    console.log("Local WAL -> fake model -> synthetic send (ms)", samples);
  }, 20000);
  it("lists exact peers, reads local history and computes response time without marking read", () => {
    const { direct, group, inbox, db, add } = fixture();
    expect(group.chat).toMatchObject({ name: "Lunch plans", group: true, members: [bo, anna], unread: true });
    const [first] = inbox.history(direct);
    expect(first).toMatchObject({ from: anna, text: "Private old DM" });
    add(1, "and this", 1, first!.at + 5_000);
    add(1, "ok", 0, first!.at + 120_000);
    expect(responseTimes(inbox.history(direct))).toEqual({ minutes: 2, count: 1 });
    expect(db.prepare("SELECT SUM(is_read) AS n FROM message").get()?.n).toBe(0);
    db.exec("UPDATE message SET service='SMS' WHERE ROWID=4");
    expect(inbox.recent()).toEqual([group]);
    expect(() => inbox.history(direct)).toThrow();
  });
  it("reads typedstream short and long strings and rejects unknown or truncated data", () => {
    for (const text of ["Hello, world 🌍", "g".repeat(300)]) {
      const bytes = Buffer.from(text);
      const len = bytes.length < 128 ? [bytes.length] : [0x81, bytes.length % 256, bytes.length >> 8];
      const body = Buffer.concat([Buffer.from("NSString\x01\x94\x84\x01+", "latin1"), Buffer.from(len), bytes, Buffer.from([0x86])]);
      expect(messageText({ body })).toBe(text);
      expect(messageText({ body: body.subarray(0, -2) })).toBeNull();
    }
    expect(messageText({ body: Buffer.from("secret") })).toBeNull();
  });
  it("scopes context to new addressed messages and suppresses echoes, reactions, replay, stale sync and attachments", async () => {
    const { group, db, add, send, binding, texting } = fixture();
    texting.start(group, "bot-account", binding);
    add(1, "@StartupBot DM");
    add(2, "private unrelated group reply");
    add(2, "@StartupBot sent", 0);
    add(2, "@StartupBot verify SB-123456789 now");
    add(2, "@StartupBot delayed", 1, Date.now() - 30_000);
    add(2, "@StartupBot \ufffc");
    add(2, "@StartupBot stranger", 3);
    add(2, "@StartupBot reaction");
    db.exec("UPDATE message SET associated_message_type=2001 WHERE text LIKE '%reaction'");
    const row = add(2, "@StartupBot: Which day?", 2);
    const duplicate = add(2, "@StartupBot repeated", 2);
    db.exec("UPDATE message SET guid=(SELECT guid FROM message WHERE ROWID=" + row + ") WHERE ROWID=" + duplicate);
    await texting.poll();
    await texting.poll();
    expect(binding.reply).toHaveBeenCalledOnce();
    const prompt = binding.reply.mock.calls[0]![0];
    expect(prompt).toContain("Which day?");
    for (const secret of [anna, bo, "old", "unrelated", "delayed", "DM", "reaction", "stranger"]) expect(prompt).not.toContain(secret);
    expect(send).toHaveBeenCalledWith(group, "bot-account", "Saturday", expect.any(AbortSignal));
    add(2, "@startupbot What time?");
    await texting.poll();
    expect(binding.reply.mock.calls[1]![0]).toContain("Saturday");
    expect(texting.state().session?.remaining).toBe(18);
  });
  it("honours STOP before processing a batch or submitting a response in flight", async () => {
    const { direct, group, add, send, binding, texting } = fixture();
    texting.start(direct, "mac", binding);
    add(1, "hello");
    add(1, "STOP");
    await texting.poll();
    expect(binding.reply).not.toHaveBeenCalled();
    expect(texting.state().stopped).toBe("ended");
    texting.start(group, "mac", binding);
    add(2, "@StartupBot question");
    binding.reply.mockImplementationOnce(async () => { add(2, "@StartupBot Stop", 2); return "late"; });
    await texting.poll();
    expect(send).not.toHaveBeenCalled();
    expect(texting.state().stopped).toBe("ended");
  });
  it("honours STOP sent during review or the macOS confirmation dialog", () => {
    const { group, inbox, add, texting, binding } = fixture();
    const atReview = inbox.watermark();
    add(2, "@StartupBot STOP", 2);
    expect(() => texting.start(group, "mac", binding, atReview)).toThrow("stopped");
    expect(texting.state().session).toBeUndefined();
    expect(binding.reply).not.toHaveBeenCalled();
  });
  it("sees STOP beyond the first page and while waiting for a live account check", async () => {
    const { direct, group, add, check, binding, texting, send } = fixture();
    texting.start(group, "mac", binding);
    add(2, "@StartupBot question", 1);
    for (let i = 0; i < 60; i++) add(2, "ordinary group chatter", 2);
    add(2, "STOP", 2);
    await texting.poll();
    expect(binding.reply).not.toHaveBeenCalled();
    expect(texting.state().stopped).toBe("ended");
    texting.start(direct, "mac", binding);
    add(1, "second question");
    check.mockImplementationOnce(async () => { add(1, "STOP"); });
    await texting.poll();
    expect(binding.reply).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(texting.state().stopped).toBe("ended");
  });
  it("refuses a new model request on a changed Messages account", async () => {
    const { direct, add, db, check, binding, texting } = fixture();
    texting.start(direct, "mac", binding);
    const row = add(1, "what day?");
    db.prepare("UPDATE message SET account_guid = 'another-account' WHERE ROWID = ?").run(row);
    await texting.poll();
    expect(texting.state().stopped).toBe("changed");
    texting.start(direct, "mac", binding);
    add(1, "second question");
    check.mockRejectedValueOnce(new Error("changed"));
    await texting.poll();
    expect(binding.reply).not.toHaveBeenCalled();
    expect(texting.state().stopped).toBe("changed");
  });
  it("cancels an in-flight model request on STOP while keeping overlapping polls idempotent", async () => {
    vi.useFakeTimers();
    const { direct, add, db, binding, texting, send } = fixture();
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    binding.reply.mockImplementationOnce(async (_, signal) => {
      markStarted();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return "late";
    });
    texting.start(direct, "mac", binding);
    add(1, "question");
    const first = texting.poll();
    await started;
    await texting.poll();
    const stop = add(1, "STOP");
    db.prepare("UPDATE message SET destination_caller_id = NULL WHERE ROWID = ?").run(stop);
    await vi.advanceTimersByTimeAsync(4000);
    await first;
    expect(texting.state().stopped).toBe("ended");
    expect(binding.reply).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
  it("supports direct texting and never carries DM context into a group", async () => {
    const { direct, group, add, send, binding, texting } = fixture();
    texting.start(direct, "mac", binding);
    add(1, "personal request");
    await texting.poll();
    expect(send).toHaveBeenCalledOnce();
    texting.stop();
    texting.start(group, "mac", binding);
    add(2, "@StartupBot lunch?");
    await texting.poll();
    expect(binding.reply.mock.calls[1]![0]).not.toContain("personal request");
  });
  it.each(["membership", "edited", "revoked", "stopped"])("blocks changes during generation (%s)", async reason => {
    const { direct, add, send, binding, texting, db } = fixture();
    texting.start(direct, "mac", binding);
    const id = add(1, "please");
    binding.reply.mockImplementationOnce(async () => {
      if (reason === "membership") db.exec("INSERT INTO chat_handle_join VALUES (1,2)");
      if (reason === "edited") db.prepare("UPDATE message SET text='new' WHERE ROWID=?").run(id);
      if (reason === "revoked") binding.valid.mockReturnValue(false);
      if (reason === "stopped") texting.stop();
      return "not safe";
    });
    await texting.poll();
    expect(send).not.toHaveBeenCalled();
    expect(texting.state().session).toBeUndefined();
  });
  it("never retries a lost acknowledgement, even on a fresh grant", async () => {
    const { direct, add, send, binding, texting } = fixture();
    texting.start(direct, "mac", binding);
    add(1, "one");
    add(1, "two");
    send.mockRejectedValueOnce(new Error("unknown"));
    await Promise.all([texting.poll(), texting.poll()]);
    expect(texting.state().stopped).toBe("uncertain");
    texting.start(direct, "mac", binding);
    await texting.poll();
    expect(send).toHaveBeenCalledOnce();
  });
  it("enforces both limits and does not backfill", async () => {
    vi.useFakeTimers();
    const { direct, add, send, binding, texting } = fixture();
    texting.start(direct, "mac", binding);
    for (let i = 0; i < 21; i++) add(1, "question " + i);
    await texting.poll();
    expect(send).toHaveBeenCalledTimes(20);
    expect(texting.state().stopped).toBe("ended");
    texting.start(direct, "mac", binding);
    vi.setSystemTime(Date.now() + 1_801_000);
    add(1, "too late");
    await texting.poll();
    expect(send).toHaveBeenCalledTimes(20);
    expect(texting.state().stopped).toBe("ended");
  });
});

describe("iMessage phone and Apple email linking", () => {
  it("normalizes only complete addresses and keeps control characters out of vCards", () => {
    expect(normalizeIMessageAddress("+84 (912) 345-678")).toBe("+84912345678");
    expect(normalizeIMessageAddress("A+Bot@Example.test")).toBe("a+bot@example.test");
    for (const bad of ["0912345678", "+012345", "test@local", "..a@site.test", "bot@example.test\r\nTEL:+12025550124", "A B@example.test"]) {
      expect(botContact(bad)).toBeNull();
    }
    expect(botContact("+1 202 555 0123")).toContain("TEL;TYPE=CELL:+12025550123");
    expect(botContact(anna)).toContain("EMAIL;TYPE=INTERNET:" + anna);
    expect(botContact("+tag@example.test")).toContain("EMAIL;TYPE=INTERNET:+tag@example.test");
  });
  it("requires a fresh direct message to the right bot from each exact identity", () => {
    const { inbox, direct, group, db, add } = fixture();
    const links = createMessageLink(inbox);
    const challenge = links.begin("a", "thread", anna, "bot@example.test")!;
    const verify = () => links.verify("a", "thread", challenge.id);
    add(2, challenge.code);
    add(1, challenge.code, 0);
    add(1, challenge.code, 2);
    const wrong = add(1, challenge.code);
    db.prepare("UPDATE message SET destination_caller_id='wrong@example.test' WHERE ROWID=?").run(wrong);
    expect(verify()).toBeUndefined();
    add(1, challenge.code);
    expect(links.verify("x", "thread", challenge.id)).toBeUndefined();
    expect(verify()).toBe(direct.chat.key);
    expect(verify()).toBeUndefined();
    expect(links.destination("a", group)).toBe("bot@example.test");
    expect(links.destination("x", group)).toBeUndefined();
    db.exec("INSERT INTO chat VALUES ('iMessage;-;+12025550123',NULL,'+12025550123','iMessage'); INSERT INTO chat_handle_join VALUES (3,2)");
    const phone = links.begin("a", "thread", bo, "bot@example.test")!;
    add(3, phone.code, 2);
    expect(links.verify("a", "thread", phone.id)).toBeTruthy();
    expect(links.list("a").map(l => l.address)).toEqual([anna, bo]);
    links.unlink("a");
    expect(links.destination("a", group)).toBeUndefined();
  });
  it("expires challenges, replaces old challenges and never forwards link codes", async () => {
    vi.useFakeTimers();
    const { inbox, direct, add, texting, binding } = fixture();
    const links = createMessageLink(inbox);
    const old = links.begin("a", "thread", anna, "bot@example.test")!;
    const next = links.begin("a", "thread", anna, "bot@example.test")!;
    texting.start(direct, "mac", binding);
    add(1, old.code);
    add(1, next.code);
    add(1, "StartupBot · " + next.code + " · 5 min.", 0);
    add(1, "Code " + next.code.slice(3));
    await texting.poll();
    expect(binding.reply).not.toHaveBeenCalled();
    expect(inbox.history(direct).map(line => line.text)).toEqual(["Private old DM"]);
    expect(links.verify("a", "thread", old.id)).toBeUndefined();
    vi.setSystemTime(next.expires);
    expect(links.verify("a", "thread", next.id)).toBeUndefined();
  });
});
