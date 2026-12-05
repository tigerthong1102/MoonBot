import type { TwinLearningRow } from "../ai-twin-learning.ts";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SOURCES_PER_BATCH = 4;

export type TwinEvidenceBatch = {
  built: Set<string>;
  started: number;
  remainingMessages: number;
  status?: "scanning" | "too_large";
};
export function twinEvidenceBatch(): TwinEvidenceBatch {
  return { built: new Set(), started: performance.now(), remainingMessages: 4_000 };
}

type Mode = "evidence" | "proof" | "recent";
type Entry = { digest: string; bytes: number; modes: Partial<Record<Mode, TwinLearningRow[]>> };

export function createTwinEvidenceCheckpoints() {
  const entries = new Map<string, Entry>();
  let bytes = 0;
  let expiry: NodeJS.Timeout | undefined;
  function clear() {
    clearTimeout(expiry);
    expiry = undefined;
    entries.clear();
    bytes = 0;
  }
  function forget(thread: string) {
    bytes -= entries.get(thread)?.bytes ?? 0;
    entries.delete(thread);
  }
  return {
    clear, forget,
    retain(sources: ReadonlySet<string>) {
      for (const thread of entries.keys()) if (!sources.has(thread)) forget(thread);
    },
    rows(thread: string, digest: string, mode: Mode, batch: TwinEvidenceBatch, compute: () => TwinLearningRow[]) {
      if (batch.status) return [];
      let entry = entries.get(thread);
      if (entry && entry.digest !== digest) { forget(thread); entry = undefined; }
      const cached = entry?.modes[mode];
      if (cached) return cached;
      if (!batch.built.has(thread) && (batch.built.size >= MAX_SOURCES_PER_BATCH || (batch.built.size && performance.now() - batch.started >= 35))) {
        batch.status = "scanning";
        return [];
      }
      batch.built.add(thread);
      const rows = compute();
      let added = 32;
      for (const row of rows) {
        added += 64 + Buffer.byteLength(JSON.stringify(row));
        if (bytes + added > MAX_BYTES) { batch.status = "too_large"; return []; }
      }
      entry ??= { digest, bytes: 0, modes: {} };
      entry.modes[mode] = rows;
      entry.bytes += added;
      bytes += added;
      entries.set(thread, entry);
      clearTimeout(expiry);
      expiry = setTimeout(clear, 60_000).unref();
      return rows;
    },
  };
}
