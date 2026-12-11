import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { desktopTwinProvenance as proof, closeMessageDb, prepared } from "./message-db.ts";
import type { RequestAuth } from "./request-auth.ts";
import { Store, type Message } from "./store.ts";

const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
const phone = { ...owner, companionDevice: "phone" };
function fixture() {
  const store = new Store(() => ({ instanceId: "test", model: "test" }));
  const bot = store.createBot({ name: "Owner" });
  const thread = bot.threadId;
  const epoch = randomUUID();
  proof.opened(owner, bot.id, thread, () => epoch);
  const key = randomUUID(), text = "Synthetic owner words.";
  const append = (queueId?: string) => store.appendMessage(thread, { role: "user", kind: "text", sendId: key, text, queueId });
  return { store, bot, thread, epoch, key, text, append };
}

it.each(["owner", "phone", "service", "legacy", "queue", "replay", "failed", "changed", "replaced", "revoked"])("records only a committed owner send (%s)", async kind => {
  const f = fixture();
  let epoch = f.epoch;
  const principal: RequestAuth = kind === "phone" ? phone : kind === "service" ? { ...owner, trust: "service" } :
    kind === "legacy" ? { kind: "loopback", scopes: ["admin"] } : owner;
  let row: Message | undefined = kind === "replay" ? f.append() : undefined;
  const pending = proof.capture(principal, f.thread, f.key, f.text, () => epoch, async () => {
    row ??= f.append(kind === "queue" ? "queued" : undefined);
    if (kind === "failed") throw new Error("interrupted after transcript commit");
    if (kind === "changed") f.store.patchMessage(f.thread, row.id, { text: "Other text." });
    if (kind === "replaced") {
      prepared("DELETE FROM messages WHERE thread_id=? AND id=?").run(f.thread, row.id);
      f.store.importTranscript(f.thread, [row], row.id, []);
    }
    if (kind === "revoked") epoch = randomUUID();
    return { ok: true, threadId: f.thread, message: row };
  });
  if (kind === "failed") await expect(pending).rejects.toThrow("interrupted");
  else await pending;
  closeMessageDb();
  expect(proof.proves(f.epoch, f.thread, [row!])).toBe(kind === "owner");
  expect(proof.proves(randomUUID(), f.thread, [row!])).toBe(false);
});

it("refuses imported and phone-created conversation origins", () => {
  const f = fixture(), other = randomUUID();
  proof.opened(phone, f.bot.id, other, () => f.epoch);
  expect(proof.ownsThread(f.epoch, f.bot.id, other)).toBe(false);
  expect(proof.ownsThread(f.epoch, "different-bot", f.thread)).toBe(false);
  proof.forgetThread(f.thread);
  expect(proof.ownsThread(f.epoch, f.bot.id, f.thread)).toBe(false);
});

it.each(["scope", "thread"])("withdraws the complete %s in one durable generation per source", async mode => {
  const f = fixture();
  for (let n = 0; n < 8; n++) {
    const sendId = randomUUID(), text = `Owner note ${n}.`;
    await proof.capture(owner, f.thread, sendId, text, () => f.epoch, async () => ({
      ok: true, threadId: f.thread, message: f.store.appendMessage(f.thread, { role: "user", kind: "text", text, sendId }),
    }));
  }
  const receipts = prepared("SELECT count(*) AS n FROM desktop_twin_sends WHERE thread=?");
  expect(receipts.get(f.thread)?.n).toBe(8);
  prepared("CREATE TEMP TABLE observed_twin_rotation(thread TEXT)").run();
  prepared(`CREATE TEMP TRIGGER count_twin_rotation AFTER UPDATE OF token ON twin_source_generations
    WHEN NEW.token != OLD.token BEGIN INSERT INTO observed_twin_rotation VALUES(NEW.thread); END`).run();
  if (mode === "scope") proof.retainEpoch(randomUUID());
  else proof.forgetThread(f.thread);
  expect(prepared("SELECT count(*) AS n FROM observed_twin_rotation WHERE thread=?").get(f.thread)?.n).toBe(1);
  expect(receipts.get(f.thread)?.n).toBe(0);
  expect(proof.ownsThread(f.epoch, f.bot.id, f.thread)).toBe(false);
  expect(proof.sourceCurrent(f.thread)).toBe(true);
});

it("checks receipt batches beyond 128 messages and refuses a missing receipt in a later batch", async () => {
  const f = fixture();
  const rows: Message[] = [];
  for (let n = 0; n < 260; n++) {
    const sendId = randomUUID(), text = `Synthetic owner message ${n}.`;
    const result = await proof.capture(owner, f.thread, sendId, text, () => f.epoch, async () => ({
      ok: true, threadId: f.thread, message: f.store.appendMessage(f.thread, { role: "user", kind: "text", sendId, text }),
    }));
    if (!("message" in result)) throw new Error("Missing chat message");
    rows.push(result.message);
  }
  expect(proof.proves(f.epoch, f.thread, rows)).toBe(true);
  const changed = rows[200]!;
  f.store.patchMessage(f.thread, changed.id, { text: "Changed after approval." });
  expect(proof.proves(f.epoch, f.thread, rows)).toBe(false);
  expect(proof.proves(randomUUID(), f.thread, rows)).toBe(false);
});

it("keeps a committed chat message when staging its learning receipt fails", async () => {
  const f = fixture();
  prepared("CREATE TEMP TRIGGER reject_twin_proof BEFORE INSERT ON desktop_twin_sends BEGIN SELECT RAISE(ABORT,'fixture failure'); END").run();
  try {
    const result = await proof.capture(owner, f.thread, f.key, f.text, () => f.epoch, async () => ({
      ok: true, threadId: f.thread, message: f.append(),
    }));
    if (!("message" in result)) throw new Error("Missing chat message");
    expect(f.store.messagesFor(f.thread).some(row => row.id === result.message.id)).toBe(true);
    expect(proof.proves(f.epoch, f.thread, [result.message])).toBe(false);
  } finally { prepared("DROP TRIGGER reject_twin_proof").run(); }
});
