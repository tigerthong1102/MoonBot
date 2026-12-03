import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";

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
    expect(a.committed(receipt!)).toBe(true);
    expect(a.committed(receipt!)).toBe(false);
    expect(b.reserve("123", "456", "refresh-secret-one")).toBeUndefined();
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
    expect(() => ledger.committed(receipt!)).toThrow("transaction-active");
    expect(() => ledger.recoverAfterReauthorization("123", "456", receipt!, "new-token")).toThrow("transaction-active");
    db.exec("ROLLBACK");
    expect(ledger.committed(receipt!)).toBe(true);
  } finally { db.close(); }
});

it("recovers an uncertain rotation using a distinct replacement fingerprint", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const first = ledger.reserve("123", "456", "old-token")!;
    expect(ledger.pending("123", "456")).toBe(first);
    expect(ledger.recoverAfterReauthorization("123", "456", first, "old-token")).toBe(false);
    expect(ledger.recoverAfterReauthorization("123", "789", first, "new-token")).toBe(false);
    expect(ledger.recoverAfterReauthorization("123", "456", first, "new-token")).toBe(true);
    expect(ledger.reserve("123", "456", "old-token")).toBeUndefined();
    const second = ledger.reserve("123", "456", "new-token")!;
    expect(second).toBeTypeOf("string");
    expect(ledger.recoverAfterReauthorization("123", "456", first, "newer-token")).toBe(false);
    expect(ledger.pending("123", "456")).toBe(second);
    expect(ledger.recoverAfterReauthorization("123", "456", second, "new-token")).toBe(false);
    expect(ledger.recoverAfterReauthorization("123", "456", second, "newer-token")).toBe(true);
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
    expect(ledger.committed(receipt!)).toBe(true);
  } finally { db.close(); }
});
