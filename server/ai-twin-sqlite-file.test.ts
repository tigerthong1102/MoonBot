import { randomUUID } from "node:crypto";
import { copyFileSync, linkSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openTwinProfileGuard } from "./ai-twin-profile-guard-file.ts";
import { openTwinSqliteMemoryFile } from "./ai-twin-sqlite-file.ts";

it("opens a private memory across restarts and refuses a replaced database", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-memory-file-"));
  const path = join(dir, "memory.db"), ledger = openTwinProfileGuard(join(dir, "private"), "fixture", true);
  try {
    const opened = openTwinSqliteMemoryFile(path, ledger.guard, true), twinId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    opened.memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    opened.close();
    const reopened = openTwinSqliteMemoryFile(path, ledger.guard);
    try {
      expect(reopened.memory.profile("fixture")?.twinId).toBe(twinId);
      copyFileSync(path, path + ".copy");
      let replaced = false;
      try {
        renameSync(path, path + ".old");
        replaced = true;
      } catch (error) {
        // Windows SQLite may block the rename while the database handle is open.
        if (process.platform !== "win32" || !["EBUSY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      }
      if (replaced) {
        renameSync(path + ".copy", path);
        expect(() => reopened.memory.profile("fixture")).toThrow("Twin memory file unavailable");
        const reflected = Object.getOwnPropertyDescriptor(reopened.memory, "profile")?.value as typeof reopened.memory.profile;
        expect(() => reflected("fixture")).toThrow("Twin memory file unavailable");
      } else {
        expect(reopened.memory.profile("fixture")?.twinId).toBe(twinId);
      }
    } finally { reopened.close(); }
    expect(() => reopened.close()).not.toThrow();
    linkSync(path, path + ".link");
    expect(() => openTwinSqliteMemoryFile(path, ledger.guard)).toThrow("Twin memory file unavailable");
  } finally { ledger.close(); rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("rejects a symlink and preserves an existing database on create", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-memory-path-"));
  const path = join(dir, "memory.db"), ledger = openTwinProfileGuard(join(dir, "private"), "fixture", true);
  try {
    const opened = openTwinSqliteMemoryFile(path, ledger.guard, true);
    opened.close();
    expect(() => openTwinSqliteMemoryFile(path, ledger.guard, true)).toThrow();
    const link = join(dir, "link.db");
    symlinkSync(path, link);
    expect(() => openTwinSqliteMemoryFile(link, ledger.guard)).toThrow("Twin memory file unavailable");
    const reopened = openTwinSqliteMemoryFile(path, ledger.guard);
    reopened.close();
  } finally { ledger.close(); rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("withholds a page if the memory file changes during its final authorization", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-memory-race-"));
  const path = join(dir, "memory.db"), ledger = openTwinProfileGuard(join(dir, "private"), "fixture", true);
  try {
    const opened = openTwinSqliteMemoryFile(path, ledger.guard, true), twinId = randomUUID();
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
  } finally { ledger.close(); rmSync(dir, { recursive: true, force: true }); }
});
