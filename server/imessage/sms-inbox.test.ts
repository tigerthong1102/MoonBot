import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { smsNumber } from "../../shared/sms.ts";
import { forwardedSms, type SmsLine } from "./sms-inbox.ts";
import { smsReceivers } from "./sms-session.ts";

const numbers = ["+12025550145", "+447700900123", "+84900000001", "+819000000001", "+61491570006", "+390212345678", "+4915100000000", "+919000000001"];
const destination = "+12025550110";
const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); vi.useRealTimers(); });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "startupbot-sms-"));
  const path = join(dir, "chat.db");
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE message(guid TEXT, text TEXT, handle_id INTEGER, destination_caller_id TEXT, date INTEGER, service TEXT,
      is_from_me INTEGER, is_read INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0,
      attributedBody BLOB, date_retracted INTEGER DEFAULT 0, cache_has_attachments INTEGER DEFAULT 0);
    CREATE TABLE handle(id TEXT);
    CREATE TABLE chat(guid TEXT, service_name TEXT, chat_identifier TEXT);
    CREATE TABLE chat_handle_join(chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE chat_message_join(chat_id INTEGER, message_id INTEGER);`);
  for (const n of numbers) {
    const id = db.prepare("INSERT INTO handle VALUES (?)").run(n).lastInsertRowid;
    db.prepare("INSERT INTO chat VALUES (?, 'any', ?)").run("any;-;" + n, n);
    db.prepare("INSERT INTO chat_handle_join VALUES (?,?)").run(id, id);
  }
  let serial = 0;
  function add(i: number, text: string, to: string | null = destination, service = "SMS", sent = 0) {
    const stamp = BigInt(Date.now() - Date.UTC(2001, 0, 1)) * 1_000_000n;
    const row = db.prepare("INSERT INTO message(guid,text,handle_id,destination_caller_id,date,service,is_from_me) VALUES(?,?,?,?,?,?,?)")
      .run("id" + ++serial, text, i + 1, to, stamp, service, sent).lastInsertRowid;
    db.prepare("INSERT INTO chat_message_join VALUES (?,?)").run(i + 1, row);
  }
  const sms = smsReceivers(forwardedSms(path));
  cleanup.push(() => { sms.close("bot"); db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { add, sms, db };
}
it("preserves explicit international numbers without guessing a country or dropping significant zeroes", () => {
  expect(smsNumber("+39 (02) 1234-5678")).toBe(numbers[5]);
  for (const n of numbers) expect(smsNumber(n)).toBe(n);
  for (const n of ["", "555", "00441", "+0012345678", "mail@example.test", "+44; DROP", "+1234567890123456"]) expect(smsNumber(n)).toBeNull();
});
it("receives direct forwarded SMS across eight calling codes without touching the unread bit or reading old messages", () => {
  const { add, sms, db } = fixture();
  add(0, "Previous conversation");
  const state = sms.open("bot", destination, numbers, () => true);
  expect(new Set(state.peers.map(p => p.phrase)).size).toBe(8);
  for (const [i, peer] of state.peers.entries()) {
    add(i, state.peers[(i + 1) % numbers.length]!.phrase!);
    add(i, "Not paired");
    add(i, peer.phrase!);
    add(i, "Hello from region " + i, ["P:", "tel:", ""][i % 3]! + destination);
  }
  const current = sms.check("bot")!;
  expect(current.messages.map(m => [m.from, m.text])).toEqual(numbers.map((n,i) => [n, "Hello from region " + i]));
  expect(current.peers.every(p => !p.phrase)).toBe(true);
  expect(sms.check("other")).toBeNull();
  expect(sms.check("bot")!.messages).toEqual(current.messages);
  expect(db.prepare("SELECT SUM(is_read) AS n FROM message").get()?.n).toBe(0);
  add(0, "STOP");
  add(0, "Do not accept");
  expect(sms.check("bot")!.messages.map(m => m.from)).toEqual(numbers.slice(1));
  sms.close("bot");
  expect(sms.check("bot")).toBeNull();
});
it("rejects mixed services, groups, other SIMs, unknown senders, codes, attachments and echoes", () => {
  const { add, sms, db } = fixture();
  const state = sms.open("bot", destination, numbers.slice(0,2), () => true);
  state.peers.forEach((p,i) => add(i, p.phrase!));
  sms.check("bot");
  add(0, "SIM", numbers[2]);
  add(0, "Unknown", null);
  add(0, "Blue", destination, "iMessage");
  add(0, "Outgoing", destination, "SMS", 1);
  add(0, "RCS", destination, "RCS");
  add(0, "Your verification code is 132 644");
  add(0, "Credential １２０３");
  add(0, "Attachment");
  db.exec("UPDATE message SET cache_has_attachments=1 WHERE text='Attachment'");
  add(2, "Uninvited");
  db.exec("INSERT INTO chat_handle_join VALUES(2,3)");
  add(1, "Group");
  expect(sms.check("bot")!.messages).toEqual([]);
});
it("limits new messages, rejects concurrent claims and stops when ownership changes", () => {
  const { add, sms } = fixture();
  let valid = true;
  const sender = numbers[0]!;
  for (const invalid of [[sender,sender], [destination], [], ["local"]]) {
    expect(() => sms.open("bot", destination, invalid, () => true)).toThrow();
  }
  const state = sms.open("bot", destination, [sender], () => valid);
  expect(() => sms.open("other", destination, [sender], () => true)).toThrow();
  add(0, state.peers[0]!.phrase!);
  for (let i = 1; i <= 51; i++) add(0, "Update " + i);
  const current = sms.check("bot")!;
  expect(current.messages).toHaveLength(50);
  expect(current.messages[0]!.text).toBe("Update 2");
  valid = false;
  expect(sms.check("bot")).toBeNull();
});
it("wakes from a background signal, rejects delayed pre-join texts, expires pending invites and clears the session", () => {
  vi.useFakeTimers();
  let wake = () => {};
  let events: SmsLine[] = [];
  const read = vi.fn(() => ({ cursor: 0, lines: events }));
  const sms = smsReceivers({ watermark: () => 0, listen: cb => { wake = cb; }, read });
  const state = sms.open("bot", destination, numbers, () => true);
  const peer = state.peers[0]!;
  vi.advanceTimersByTime(500);
  events = [
    { id: "one", text: peer.phrase!, from: peer.number, at: Date.now() },
    { id: "two", text: "Delayed before pairing", from: peer.number, at: Date.now()-200 },
    { id: "three", text: "Received", from: peer.number, at: Date.now() },
  ];
  wake(); wake(); vi.advanceTimersByTime(110);
  expect(read).toHaveBeenCalledTimes(2);
  expect(sms.check("bot")!.messages.map(m => m.text)).toEqual(["Received"]);
  events = [];
  vi.setSystemTime(state.joinUntil + 1);
  expect(sms.check("bot")!.peers).toEqual([{ number: peer.number }]);
  vi.setSystemTime(state.until + 1);
  expect(sms.check("bot")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("checks access without reading a message or creating a missing database", () => {
  const { db, sms } = fixture();
  expect(sms.access()).toBe("ready");
  db.exec("ALTER TABLE message RENAME COLUMN destination_caller_id TO unknown_line");
  expect(sms.access()).toBe("unsupported");
  const absent = join(tmpdir(), "startupbot-missing-folder", "chat.db");
  expect(forwardedSms(absent).access!()).toBe("unavailable");
});
