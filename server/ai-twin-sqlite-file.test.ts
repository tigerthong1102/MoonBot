import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { acquireDataDirLease } from "./data-dir-lease.ts";
import { openTwinProfileGuard } from "./ai-twin-profile-guard-file.ts";
import { openTwinSqliteMemoryFile } from "./ai-twin-sqlite-file.ts";

it("opens a private memory across restarts and refuses a replaced database", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-memory-file-"));
  const path = join(dir, "memory.db"), lease = acquireDataDirLease(dir), ledger = openTwinProfileGuard(join(dir, "private"), "fixture", true);
  try {
    const opened = openTwinSqliteMemoryFile(path, ledger.guard, lease.assertActive, true), twinId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    opened.memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    opened.close();
    const reopened = openTwinSqliteMemoryFile(path, ledger.guard, lease.assertActive);
    expect(reopened.memory.profile("fixture")?.twinId).toBe(twinId);
    const leasePath = join(dir, "openmausbot-server.lease");
    renameSync(leasePath, leasePath + ".held");
    expect(() => reopened.memory.profile("fixture")).toThrow(/lease.*(?:lost|unavailable)/i);
    renameSync(leasePath + ".held", leasePath);
    copyFileSync(path, path + ".copy");
    renameSync(path, path + ".old");
    renameSync(path + ".copy", path);
    expect(() => reopened.memory.profile("fixture")).toThrow("Twin memory file unavailable");
    const reflected = Object.getOwnPropertyDescriptor(reopened.memory, "profile")?.value as typeof reopened.memory.profile;
    expect(() => reflected("fixture")).toThrow("Twin memory file unavailable");
    reopened.close();
    expect(() => reopened.close()).not.toThrow();
  } finally { ledger.close(); lease.release(); rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("rejects a symlink and preserves an existing database on create", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-memory-path-"));
  const path = join(dir, "memory.db"), lease = acquireDataDirLease(dir), ledger = openTwinProfileGuard(join(dir, "private"), "fixture", true);
  try {
    const opened = openTwinSqliteMemoryFile(path, ledger.guard, lease.assertActive, true);
    opened.close();
    expect(() => openTwinSqliteMemoryFile(path, ledger.guard, lease.assertActive, true)).toThrow();
    const link = join(dir, "link.db");
    symlinkSync(path, link);
    expect(() => openTwinSqliteMemoryFile(link, ledger.guard, lease.assertActive)).toThrow("Twin memory file unavailable");
    const reopened = openTwinSqliteMemoryFile(path, ledger.guard, lease.assertActive);
    reopened.close();
  } finally { ledger.close(); lease.release(); rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("withholds a page if the memory file changes during its final authorization", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-memory-race-"));
  const path = join(dir, "memory.db"), lease = acquireDataDirLease(dir), ledger = openTwinProfileGuard(join(dir, "private"), "fixture", true);
  try {
    const opened = openTwinSqliteMemoryFile(path, ledger.guard, lease.assertActive, true), twinId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    opened.memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [
      { id: randomUUID(), question: "When?", answer: "Friday.", source: "owner", origin: "manual", updatedAt: 1 },
    ]);
    copyFileSync(path, path + ".copy");
    let checks = 0;
    expect(() => opened.memory.page("fixture", twinId, 10, () => {
      if (++checks === 3) { renameSync(path, path + ".old"); renameSync(path + ".copy", path); }
      return true;
    })).toThrow("Twin memory file unavailable");
    opened.close();
  } finally { ledger.close(); lease.release(); rmSync(dir, { recursive: true, force: true }); }
});
