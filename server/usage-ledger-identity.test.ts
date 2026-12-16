import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { removeTempDir } from "./testing/cleanup.ts";
import { readUsage, usageFileFor, usageLedgerParses } from "./usage-ledger.ts";

const identity = vi.hoisted(() => ({ ino: 2n ** 55n }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    fstatSync(fd: number, options?: { bigint?: boolean }) {
      const size = fs.fstatSync(fd, { bigint: true }).size;
      return options?.bigint
        ? { size, dev: 1n, mtimeNs: 1000000n, ctimeNs: 1000000n, ino: identity.ino }
        : { size: Number(size), dev: 1, mtimeMs: 1, ctimeMs: 1, ino: Number(identity.ino) };
    },
  };
});

it("invalidates equal-sized usage files with matching timestamps and different 64-bit file IDs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-identity-"));
  try {
    const at = "2026-09-01T00:00:00Z";
    const range = { from: new Date(at), to: new Date(at) };
    const file = usageFileFor(dir, range.from);
    const read = () => readUsage(dir, range, { requireReadable: true }).map(row => row.botId);
    mkdirSync(dirname(file), { recursive: true });
    const row = (botId: string) => JSON.stringify({ at, botId, model: "fixture", input: 1, output: 2, trigger: { kind: "user" } }) + "\n";
    writeFileSync(file, row("b5"));
    expect(read()).toEqual(["b5"]);
    const parsed = usageLedgerParses();
    expect(read()).toEqual(["b5"]);
    expect(usageLedgerParses()).toBe(parsed);
    writeFileSync(file + ".next", row("b6"));
    renameSync(file + ".next", file);
    expect(Number(identity.ino + 1n)).toBe(Number(identity.ino));
    identity.ino += 1n;
    expect(read()).toEqual(["b6"]);
    expect(usageLedgerParses()).toBe(parsed + 1);
  } finally {
    await removeTempDir(dir);
  }
});
