import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openTwinProfileGuard } from "./ai-twin-profile-guard-file.ts";
import { createTwinSqliteMemory } from "./ai-twin-sqlite.ts";

it("opens a private ledger across restarts and fails closed if its marker is replaced", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-guard-file-"));
  const path = join(dir, "memory.db"), folder = join(dir, "private");
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true);
    const db = new DatabaseSync(path), memory = createTwinSqliteMemory(db, opened.guard), twinId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    expect(memory.profile("fixture")?.twinId).toBe(twinId);
    opened.close(); db.close();
    const reopened = openTwinProfileGuard(folder, "fixture");
    const secondDb = new DatabaseSync(path), second = createTwinSqliteMemory(secondDb, reopened.guard);
    expect(second.profile("fixture")?.twinId).toBe(twinId);
    const marker = join(folder, "profile-revocations.id");
    renameSync(marker, marker + ".old");
    writeFileSync(marker, randomUUID(), { mode: 0o600 });
    expect(() => second.profile("fixture")).toThrow("Twin deletion ledger unavailable");
    reopened.close(); secondDb.close();
    expect(() => openTwinProfileGuard(folder, "fixture")).toThrow("Twin deletion ledger unavailable");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rejects a symlinked private directory and a missing existing ledger", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-guard-path-"));
  try {
    const real = join(dir, "real");
    const opened = openTwinProfileGuard(real, "fixture", true);
    opened.close();
    const link = join(dir, "link");
    symlinkSync(real, link, "dir");
    expect(() => openTwinProfileGuard(link, "fixture")).toThrow("Twin profile ledger files unavailable");
    rmSync(join(real, "profile-revocations.sqlite"));
    expect(() => openTwinProfileGuard(real, "fixture", true)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
