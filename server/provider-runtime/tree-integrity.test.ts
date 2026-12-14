import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runtimeTreeDigest } from "./tree-integrity.ts";

// Two same-size writes can land in the same filesystem clock tick on Windows.
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync(path: string, options: { bigint: true }) {
      const stat = fs.lstatSync(path, options);
      return Object.assign(stat, { ctimeNs: 1n, mtimeNs: 1n });
    },
  };
});

it.each([true, false])("reads current contents even with identical timestamps (package only %s)", (packageOnly) => {
  const dir = mkdtempSync(join(tmpdir(), "provider-clock-"));
  try {
    mkdirSync(join(dir, "lib"));
    const file = join(dir, "lib", "index.js");
    writeFileSync(file, "a");
    const initial = runtimeTreeDigest(dir, packageOnly);
    expect(runtimeTreeDigest(dir, packageOnly)).toBe(initial);
    writeFileSync(file, "b");
    expect(runtimeTreeDigest(dir, packageOnly)).not.toBe(initial);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
