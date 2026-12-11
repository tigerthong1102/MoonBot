import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export const GATE_OUTPUT = /^\d+-\d+-\d+-[A-Za-z0-9_.-]{1,60}\.json$/;
export const SPILL_MAX_AGE_MS = 24 * 60 * 60_000;

export function sweepSpill(dir: string, now = Date.now()): void {
  let entries: string[];
  try {
    if (!lstatSync(dir).isDirectory()) return;
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const cutoff = now - SPILL_MAX_AGE_MS;
  for (const entry of entries) {
    if (!GATE_OUTPUT.test(entry)) continue;
    try {
      const path = join(dir, entry);
      const stat = lstatSync(path);
      if (stat.isFile() && stat.mtimeMs < cutoff) rmSync(path, { force: true });
    } catch {
    }
  }
}
