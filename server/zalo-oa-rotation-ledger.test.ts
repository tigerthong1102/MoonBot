import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";

function recover(ledger: ReturnType<typeof createZaloOaRotationLedger>, app: string, account: string, original: string, token: string) {
  const nonce = ledger.beginRotationRecovery(app, account, original, token);
  return nonce ? ledger.completeRotationRecovery(app, account, nonce, token) : false;
}

it("blocks duplicate and concurrent rotation until a durable replacement is committed", () => {
  const folder = mkdtempSync(join(tmpdir(), "zalo-oa-rotation-"));
  const file = join(folder, "ledger.sqlite");
  const first = new DatabaseSync(file), second = new DatabaseSync(file);
  try {
    const a = createZaloOaRotationLedger(first), b = createZaloOaRotationLedger(second);
    const receipt = a.reserve("123", "456", "refresh-secret-one");
    expect(receipt).toBeTypeOf("string");
    expect(b.reserve("123", "456", "refresh-secret-one")).toBeUndefined();
    expect(b.reserve("123", "456", "refresh-secret-two")).toBeUndefined();
    expect(b.reserve("123", "789", "refresh-secret-one")).toBeUndefined();
    expect(a.committed(receipt!, "refresh-secret-two")).toBe(false);
    expect(a.claimReplacement(receipt!, "refresh-secret-two")).toBe(true);
    expect(a.committed(receipt!, "refresh-secret-two")).toBe(true);
    expect(a.committed(receipt!, "refresh-secret-two")).toBe(false);
    expect(b.reserve("123", "456", "refresh-secret-one")).toBeUndefined();
    expect(b.reserve("123", "456", "stale-token")).toBeUndefined();
    expect(b.reserve("123", "456", "refresh-secret-two")).toBeTypeOf("string");
  } finally { first.close(); second.close(); }
  try {
    const contents = readFileSync(file);
    expect(contents.includes(Buffer.from("refresh-secret"))).toBe(false);
    const reopened = new DatabaseSync(file);
    try {
      const ledger = createZaloOaRotationLedger(reopened);
      expect(ledger.reserve("123", "456", "refresh-secret-two")).toBeUndefined();
      expect(ledger.reserve("123", "456", "refresh-secret-three")).toBeUndefined();
    } finally { reopened.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("refuses reservations inside a transaction that could roll back after a network request", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const receipt = ledger.reserve("123", "456", "refresh-secret");
    db.exec("BEGIN IMMEDIATE");
    expect(() => ledger.reserve("123", "789", "other-secret")).toThrow("transaction-active");
    expect(() => ledger.committed(receipt!, "new-token")).toThrow("transaction-active");
    expect(() => recover(ledger, "123", "456", receipt!, "new-token")).toThrow("transaction-active");
    db.exec("ROLLBACK");
    expect(ledger.claimReplacement(receipt!, "new-token")).toBe(true);
    expect(ledger.committed(receipt!, "new-token")).toBe(true);
  } finally { db.close(); }
});

it("recovers an uncertain rotation using a distinct replacement fingerprint", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const first = ledger.reserve("123", "456", "old-token")!;
    expect(ledger.pending("123", "456")).toBe(first);
    expect(recover(ledger, "123", "456", first, "old-token")).toBe(false);
    expect(recover(ledger, "123", "789", first, "new-token")).toBe(false);
    expect(recover(ledger, "123", "456", first, "new-token")).toBe(true);
    expect(ledger.reserve("123", "456", "stale-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "old-token")).toBeUndefined();
    expect(ledger.reserve("123", "789", "new-token")).toBeUndefined();
    const other = ledger.reserve("123", "789", "other-token")!;
    expect(ledger.claimReplacement(other, "new-token")).toBe(false);
    const second = ledger.reserve("123", "456", "new-token")!;
    expect(second).toBeTypeOf("string");
    expect(recover(ledger, "123", "456", first, "newer-token")).toBe(false);
    expect(ledger.pending("123", "456")).toBe(second);
    expect(recover(ledger, "123", "456", second, "new-token")).toBe(false);
    expect(recover(ledger, "123", "456", second, "newer-token")).toBe(true);
  } finally { db.close(); }
});

it("reserves one recovery before storage and verifies replacement readback", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const original = ledger.reserve("123", "456", "old-token")!;
    const recovery = ledger.beginRotationRecovery("123", "456", original, "fresh-token")!;
    expect(recovery).toBeTypeOf("string");
    expect(ledger.beginRotationRecovery("123", "456", original, "racing-token")).toBeUndefined();
    expect(ledger.claimReplacement(original, "racing-token")).toBe(false);
    const restarted = createZaloOaRotationLedger(db);
    expect(restarted.pendingRotationRecovery("123", "456")).toBe(recovery);
    expect(restarted.completeRotationRecovery("123", "456", recovery, "wrong-token")).toBe(false);
    expect(restarted.completeRotationRecovery("123", "456", recovery, "fresh-token")).toBe(true);
    expect(restarted.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("requires the claimed replacement to match independent storage readback", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const receipt = ledger.reserve("123", "456", "old-token")!;
    expect(ledger.claimReplacement(receipt, "new-token")).toBe(true);
    expect(ledger.committed(receipt, "old-token")).toBe(false);
    expect(ledger.committed(receipt, "new-token")).toBe(true);
  } finally { db.close(); }
});

it("supersedes a lost rotation recovery only after verified store readback", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const original = ledger.reserve("123", "456", "old-token")!;
    const lost = ledger.beginRotationRecovery("123", "456", original, "lost-token")!;
    const restarted = createZaloOaRotationLedger(db);
    expect(restarted.supersedeRotationRecovery("123", "456", lost, { status: "present", token: "wrong" }, "fresh-token")).toBeUndefined();
    const next = restarted.supersedeRotationRecovery("123", "456", lost, { status: "present", token: "old-token" }, "fresh-token")!;
    expect(next).toBeTypeOf("string");
    expect(restarted.completeRotationRecovery("123", "456", lost, "lost-token")).toBe(false);
    expect(restarted.completeRotationRecovery("123", "456", next, "fresh-token")).toBe(true);
    expect(restarted.reserve("123", "456", "lost-token")).toBeUndefined();
    expect(restarted.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("rejects malformed identifiers and refresh tokens before recording a reservation", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    expect(() => ledger.reserve("bad", "456", "token")).toThrow("invalid-input");
    expect(() => ledger.reserve("123", "456", "line\nbreak")).toThrow("invalid-input");
    expect(ledger.reserve("123", "456", "valid-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("fails closed if the fingerprint key is lost while receipts remain", () => {
  const db = new DatabaseSync(":memory:");
  try {
    createZaloOaRotationLedger(db).reserve("123", "456", "refresh-secret");
    db.exec("DELETE FROM zalo_oa_rotation_key");
    expect(() => createZaloOaRotationLedger(db)).toThrow("missing-key");
  } finally { db.close(); }
});

it("returns the reservation and commit result when SQLite uses bigint counts", () => {
  const db = new DatabaseSync(":memory:", { readBigInts: true });
  try {
    const ledger = createZaloOaRotationLedger(db);
    const receipt = ledger.reserve("123", "456", "token");
    expect(receipt).toBeTypeOf("string");
    expect(ledger.claimReplacement(receipt!, "new-token")).toBe(true);
    expect(ledger.committed(receipt!, "new-token")).toBe(true);
  } finally { db.close(); }
});

it("fences a replacement token while its save outcome is pending", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const receipt = ledger.reserve("123", "456", "old-token")!;
    expect(ledger.claimReplacement(receipt, "new-token")).toBe(true);
    expect(ledger.reserve("123", "789", "new-token")).toBeUndefined();
    expect(ledger.committed(receipt, "new-token")).toBe(true);
    expect(ledger.reserve("123", "789", "new-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "new-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("migrates legacy recovery rows without assigning them to an account", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const key = Buffer.alloc(32, 42);
    const fingerprint = createHmac("sha256", key).update(JSON.stringify(["refresh", "legacy-token"])).digest("hex");
    db.exec("CREATE TABLE zalo_oa_rotation_key (id INTEGER PRIMARY KEY, secret BLOB NOT NULL); CREATE TABLE zalo_oa_rotation_recovery (fingerprint TEXT PRIMARY KEY)");
    db.prepare("INSERT INTO zalo_oa_rotation_key VALUES (1, ?)").run(key);
    db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?)").run(fingerprint);
    const ledger = createZaloOaRotationLedger(db);
    expect(ledger.reserve("123", "456", "legacy-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("recovers a verified unscoped legacy credential after interrupted reauthorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const key = Buffer.alloc(32, 42);
    const fingerprint = createHmac("sha256", key).update(JSON.stringify(["refresh", "legacy-token"])).digest("hex");
    db.exec("CREATE TABLE zalo_oa_rotation_key (id INTEGER PRIMARY KEY, secret BLOB NOT NULL); CREATE TABLE zalo_oa_rotation_recovery (fingerprint TEXT PRIMARY KEY)");
    db.prepare("INSERT INTO zalo_oa_rotation_key VALUES (1, ?)").run(key);
    db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?)").run(fingerprint);
    const ledger = createZaloOaRotationLedger(db);
    const pending = ledger.beginReauthorization("123", "456", undefined, "lost-token")!;
    expect(ledger.supersedeReauthorization("123", "456", pending, "legacy-token", "fresh-token")).toBeUndefined();
    expect(ledger.attachVerifiedLegacyReadback("123", "456", pending, "legacy-token")).toBe(true);
    const next = ledger.supersedeReauthorization("123", "456", pending, "legacy-token", "fresh-token")!;
    expect(next).toBeTypeOf("string");
    expect(ledger.completeReauthorization("123", "456", next, "fresh-token")).toBe(true);
    expect(ledger.reserve("123", "456", "legacy-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("recovers a verified untracked credential after interrupted reauthorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const pending = ledger.beginReauthorization("123", "456", undefined, "lost-token")!;
    expect(ledger.supersedeReauthorization("123", "456", pending, "old-token", "fresh-token")).toBeUndefined();
    expect(ledger.attachVerifiedUntrackedReadback("123", "456", pending, "old-token")).toBe(true);
    const next = ledger.supersedeReauthorization("123", "456", pending, "old-token", "fresh-token")!;
    expect(next).toBeTypeOf("string");
    expect(ledger.completeReauthorization("123", "456", next, "fresh-token")).toBe(true);
    expect(ledger.reserve("123", "456", "old-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("uses verified unscoped legacy readback after interrupted rotation recovery", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const key = Buffer.alloc(32, 42);
    const fingerprint = createHmac("sha256", key).update(JSON.stringify(["refresh", "legacy-token"])).digest("hex");
    db.exec("CREATE TABLE zalo_oa_rotation_key (id INTEGER PRIMARY KEY, secret BLOB NOT NULL); CREATE TABLE zalo_oa_rotation_recovery (fingerprint TEXT PRIMARY KEY)");
    db.prepare("INSERT INTO zalo_oa_rotation_key VALUES (1, ?)").run(key);
    db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?)").run(fingerprint);
    const ledger = createZaloOaRotationLedger(db);
    const original = ledger.reserve("123", "456", "old-token")!;
    const pending = ledger.beginRotationRecovery("123", "456", original, "lost-token")!;
    expect(ledger.attachVerifiedLegacyReadback("123", "456", pending, "legacy-token")).toBe(true);
    const fresh = ledger.supersedeRotationRecovery("123", "456", pending, { status: "present", token: "legacy-token" }, "fresh-token")!;
    expect(fresh).toBeTypeOf("string");
    expect(ledger.completeRotationRecovery("123", "456", fresh, "fresh-token")).toBe(true);
  } finally { db.close(); }
});

it("retires a claimed replacement after recovery through a fresh authorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const old = ledger.reserve("123", "456", "token-a")!;
    expect(ledger.claimReplacement(old, "token-b")).toBe(true);
    expect(recover(ledger, "123", "456", old, "token-c")).toBe(true);
    expect(ledger.reserve("123", "456", "token-b")).toBeUndefined();
    const next = ledger.reserve("123", "456", "token-c")!;
    expect(ledger.claimReplacement(next, "token-b")).toBe(false);
  } finally { db.close(); }
});

it("replaces the current token only after an expected-current reauthorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const initial = ledger.beginReauthorization("123", "456", undefined, "current")!;
    expect(ledger.completeReauthorization("123", "456", initial, "current")).toBe(true);
    expect(ledger.beginReauthorization("123", "456", "wrong", "fresh")).toBeUndefined();
    const next = ledger.beginReauthorization("123", "456", "current", "fresh")!;
    expect(ledger.reserve("123", "456", "current")).toBeUndefined();
    expect(ledger.completeReauthorization("123", "456", next, "fresh")).toBe(true);
    expect(ledger.reserve("123", "456", "current")).toBeUndefined();
    expect(ledger.reserve("123", "456", "unseen-stale")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("quarantines conflicting legacy recovery rows until verified reauthorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    createZaloOaRotationLedger(db);
    const key = (db.prepare("SELECT secret FROM zalo_oa_rotation_key WHERE id=1").get() as { secret: Uint8Array }).secret;
    const digest = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
    const scope = digest("scope", "123", "456");
    db.exec("DROP INDEX zalo_oa_rotation_current_scope");
    const insert = db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)");
    insert.run(digest("refresh", "legacy-a"), scope);
    insert.run(digest("refresh", "legacy-b"), scope);
    const ledger = createZaloOaRotationLedger(db);
    expect(ledger.reserve("123", "456", "unseen-stale")).toBeUndefined();
    const receipt = ledger.beginReauthorization("123", "456", undefined, "lost")!;
    const recovered = ledger.supersedeReauthorization("123", "456", receipt, "legacy-a", "fresh")!;
    expect(recovered).toBeTypeOf("string");
    expect(ledger.completeReauthorization("123", "456", recovered, "fresh")).toBe(true);
    expect(ledger.reserve("123", "456", "legacy-a")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("accepts only a scoped quarantined readback when replacing retained credentials", () => {
  const db = new DatabaseSync(":memory:");
  try {
    createZaloOaRotationLedger(db);
    const key = (db.prepare("SELECT secret FROM zalo_oa_rotation_key WHERE id=1").get() as { secret: Uint8Array }).secret;
    const digest = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
    const scope = digest("scope", "123", "456"); db.exec("DROP INDEX zalo_oa_rotation_current_scope");
    const insert = db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)");
    insert.run(digest("refresh", "legacy-a"), scope); insert.run(digest("refresh", "legacy-b"), scope);
    const ledger = createZaloOaRotationLedger(db);
    expect(ledger.beginQuarantinedReauthorization("123", "456", "unrelated", "fresh")).toBeUndefined();
    const receipt = ledger.beginQuarantinedReauthorization("123", "456", "legacy-a", "fresh")!;
    expect(ledger.completeReauthorization("123", "456", receipt, "fresh")).toBe(true);
    expect(ledger.reserve("123", "456", "legacy-a")).toBeUndefined();
  } finally { db.close(); }
});

it("bounds readback history while allowing recovery after repeated lost authorizations", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    let receipt = ledger.beginReauthorization("123", "456", undefined, "token-0")!;
    for (let i = 1; i <= 40; i++) {
      receipt = ledger.supersedeReauthorization("123", "456", receipt, undefined, `token-${i}`)!;
      expect(receipt).toBeTypeOf("string");
    }
    const row = db.prepare("SELECT COUNT(*) AS count FROM zalo_oa_reauth_readback").get() as { count: number };
    expect(row.count).toBeLessThanOrEqual(32);
    expect(ledger.completeReauthorization("123", "456", receipt, "token-40")).toBe(true);
    expect(ledger.reserve("123", "456", "token-0")).toBeUndefined();
    expect(ledger.reserve("123", "456", "token-40")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("recovers a reauthorization receipt after interrupted credential persistence", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const first = createZaloOaRotationLedger(db);
    const initial = first.beginReauthorization("123", "456", undefined, "old-token")!;
    expect(first.completeReauthorization("123", "456", initial, "old-token")).toBe(true);
    const pending = first.beginReauthorization("123", "456", "old-token", "saved-token")!;
    const restarted = createZaloOaRotationLedger(db);
    expect(restarted.pendingReauthorization("123", "456")).toBe(pending);
    expect(restarted.reserve("123", "456", "old-token")).toBeUndefined();
    expect(restarted.completeReauthorization("123", "456", pending, "wrong-token")).toBe(false);
    expect(restarted.completeReauthorization("123", "456", pending, "saved-token")).toBe(true);
    expect(restarted.reserve("123", "456", "old-token")).toBeUndefined();
    expect(restarted.reserve("123", "456", "saved-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("supersedes a lost reauthorization receipt after fresh authorization and verified readback", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const first = createZaloOaRotationLedger(db);
    const abandoned = first.beginReauthorization("123", "456", undefined, "lost-token")!;
    const restarted = createZaloOaRotationLedger(db);
    expect(restarted.supersedeReauthorization("123", "456", abandoned, "wrong-token", "fresh-token")).toBeUndefined();
    const next = restarted.supersedeReauthorization("123", "456", abandoned, undefined, "fresh-token")!;
    expect(next).toBeTypeOf("string");
    expect(restarted.supersedeReauthorization("123", "456", abandoned, undefined, "other-token")).toBeUndefined();
    const newest = restarted.supersedeReauthorization("123", "456", next, "lost-token", "newest-token")!;
    expect(newest).toBeTypeOf("string");
    expect(restarted.completeReauthorization("123", "456", newest, "newest-token")).toBe(true);
    expect(restarted.reserve("123", "456", "lost-token")).toBeUndefined();
    expect(restarted.reserve("123", "456", "fresh-token")).toBeUndefined();
    expect(restarted.reserve("123", "456", "newest-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("quarantines a legacy pending rotation that conflicts with current credentials", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const old = createZaloOaRotationLedger(db);
    const receipt = old.reserve("123", "456", "pending-token")!;
    const otherReceipt = old.reserve("123", "789", "other-pending")!;
    expect(old.claimReplacement(receipt, "candidate")).toBe(true);
    const key = (db.prepare("SELECT secret FROM zalo_oa_rotation_key WHERE id=1").get() as { secret: Uint8Array }).secret;
    const digest = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
    db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)").run(digest("refresh", "legacy-current"), digest("scope", "123", "456"));
    db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)").run(digest("refresh", "other-legacy"), digest("scope", "123", "789"));
    const ledger = createZaloOaRotationLedger(db);
    expect(ledger.claimReplacement(otherReceipt, "unexpected-token")).toBe(false);
    expect(ledger.committed(receipt, "new-token")).toBe(false);
    expect(recover(ledger, "123", "456", receipt, "fresh")).toBe(true);
    expect((db.prepare("SELECT COUNT(*) AS count FROM zalo_oa_reauth_readback WHERE scope=?")
      .get(digest("scope", "123", "456")) as { count: number }).count).toBe(0);
    expect(ledger.reserve("123", "456", "legacy-current")).toBeUndefined();
    expect(ledger.reserve("123", "456", "candidate")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("retains verified untracked readback when the history is at capacity", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    let receipt = ledger.beginReauthorization("123", "456", undefined, "token-0")!;
    for (let i = 1; i <= 32; i++) receipt = ledger.supersedeReauthorization("123", "456", receipt, undefined, `token-${i}`)!;
    expect(ledger.attachVerifiedUntrackedReadback("123", "456", receipt, "verified-stored")).toBe(true);
    const next = ledger.supersedeReauthorization("123", "456", receipt, "verified-stored", "fresh-token")!;
    expect(next).toBeTypeOf("string");
    expect(ledger.completeReauthorization("123", "456", next, "fresh-token")).toBe(true);
  } finally { db.close(); }
});

it("supports verified loss of stored credentials without accepting stale generations", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const initial = ledger.beginReauthorization("123", "456", undefined, "old-token")!;
    expect(ledger.completeReauthorization("123", "456", initial, "old-token")).toBe(true);
    const generation = ledger.currentGeneration("123", "456")!;
    expect(ledger.beginReauthorizationAfterLoss("123", "456", "a".repeat(64), "fresh-token")).toBeUndefined();
    const pending = ledger.beginReauthorizationAfterLoss("123", "456", generation, "lost-token")!;
    const next = ledger.supersedeReauthorization("123", "456", pending, undefined, "fresh-token")!;
    expect(next).toBeTypeOf("string");
    expect(ledger.completeReauthorization("123", "456", next, "fresh-token")).toBe(true);
    expect(ledger.reserve("123", "456", "old-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("recovers verified credential loss during an existing reauthorization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const initial = ledger.beginReauthorization("123", "456", undefined, "old-token")!;
    expect(ledger.completeReauthorization("123", "456", initial, "old-token")).toBe(true);
    const generation = ledger.currentGeneration("123", "456")!;
    const pending = ledger.beginReauthorization("123", "456", "old-token", "lost-token")!;
    expect(ledger.supersedeReauthorization("123", "456", pending, undefined, "fresh-token")).toBeUndefined();
    expect(ledger.noteVerifiedLoss("123", "456", pending, "a".repeat(64))).toBe(false);
    expect(ledger.noteVerifiedLoss("123", "456", pending, generation)).toBe(true);
    const fresh = ledger.supersedeReauthorization("123", "456", pending, undefined, "fresh-token")!;
    expect(ledger.completeReauthorization("123", "456", fresh, "fresh-token")).toBe(true);
    expect(ledger.reserve("123", "456", "old-token")).toBeUndefined();
    expect(ledger.reserve("123", "456", "fresh-token")).toBeTypeOf("string");
  } finally { db.close(); }
});
