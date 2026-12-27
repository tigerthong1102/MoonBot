import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { lineRegistry } from "./line-registry.ts";

it("keeps an older uncertain reservation separate from inventory across upgrades and restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "texting-order-"));
  const path = join(dir, "texting-lines.sqlite");
  try {
    const fresh = lineRegistry(":memory:", "test");
    const key = fresh.key("one");
    fresh.close();
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE lines (owner TEXT PRIMARY KEY, kind TEXT NOT NULL, peer TEXT UNIQUE, status TEXT NOT NULL, operation TEXT UNIQUE, binding TEXT UNIQUE, numberKey TEXT UNIQUE)");
    old.prepare("INSERT INTO lines(owner,kind,status) VALUES (?, 'dedicated', 'uncertain')").run(key);
    old.close();
    const upgraded = lineRegistry(path, "test");
    const line = { kind: "dedicated" as const, number: "+12025550140", revision: "rev", resourceId: "line" };
    try {
      expect(upgraded.get("one")).toMatchObject({ status: "uncertain", purchase: 1 });
      expect(() => upgraded.reserve("one", "dedicated", "")).toThrow("conflict");
      expect(() => upgraded.bind("one", line)).toThrow("unverified");
      expect(() => upgraded.allocate("one", [line])).toThrow("unresolved");
      expect(upgraded.reserve("one", "dedicated", "", true).owner).toBe(key);
      upgraded.record("one", { state: "pending", id: "operation" });
    } finally { upgraded.close(); }
    const restarted = lineRegistry(path, "test");
    try {
      expect(restarted.get("one")).toMatchObject({ status: "pending", operation: "operation", purchase: 1 });
      expect(restarted.key("one")).toBe(key);
      expect(() => restarted.reserve("one", "dedicated", "")).toThrow("conflict");
    } finally { restarted.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
