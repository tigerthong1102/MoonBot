import { heldSecretPolicyRevision } from "../../shared/redact.ts";
import type { TwinLearningRow } from "../ai-twin-learning.ts";
import type { TwinReceiptFingerprint } from "../desktop-twin-provenance.ts";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SOURCES_PER_BATCH = 4;

export type TwinEvidenceBatch = {
  built: Set<string>;
  started: number;
  remainingMessages: number;
  redaction: string | null;
  status?: "scanning" | "too_large" | "workspace_changed";
};
export function twinEvidenceBatch(): TwinEvidenceBatch {
  return { built: new Set(), started: performance.now(), remainingMessages: 4_000, redaction: heldSecretPolicyRevision() };
}

export type TwinEvidenceMode = "evidence" | "proof" | "recent";
export type TwinEvidenceAuthority =
  | { kind: "history"; actors: ReadonlySet<string>; linePolicy: string }
  | { kind: "manual"; witness: string; actors: ReadonlySet<string>; linePolicy: string }
  | { kind: "desktop-denied"; epoch: string; witness: string; linePolicy: string }
  | { kind: "desktop"; epoch: string; witness: string; rows: TwinReceiptFingerprint[]; linePolicy: string };
type Entry = { authority?: TwinEvidenceAuthority; digest: string; bytes: number; modes: Partial<Record<TwinEvidenceMode, TwinLearningRow[]>> };

export function createTwinEvidenceCheckpoints() {
  const entries = new Map<string, Entry>();
  let bytes = 0;
  let policy: string | null = null;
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
    authorizedRows(thread: string, mode: TwinEvidenceMode, batch: TwinEvidenceBatch, authorize: (proof: TwinEvidenceAuthority) => boolean) {
      const entry = entries.get(thread);
      if (!entry?.authority || policy === null || policy !== batch.redaction || (entry.authority.kind !== "desktop-denied" && !entry.modes[mode])) return;
      if (!authorize(entry.authority)) { forget(thread); return; }
      if (entry.authority.kind === "desktop-denied") return [];
      return entry.modes[mode];
    },
    rows(thread: string, digest: string, mode: TwinEvidenceMode, batch: TwinEvidenceBatch, authority: TwinEvidenceAuthority | undefined, compute: () => TwinLearningRow[]) {
      if (batch.status) return [];
      if (policy !== batch.redaction) { clear(); policy = batch.redaction; }
      if (batch.redaction === null) {
        batch.built.add(thread);
        if (batch.built.size > MAX_SOURCES_PER_BATCH) { batch.status = "too_large"; return []; }
        return compute();
      }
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
      if (!entry && authority?.kind === "desktop") added += Buffer.byteLength(JSON.stringify(authority.rows));
      if (bytes + added > MAX_BYTES) { batch.status = "too_large"; return []; }
      for (const row of rows) {
        added += 64 + Buffer.byteLength(JSON.stringify(row));
        if (bytes + added > MAX_BYTES) { batch.status = "too_large"; return []; }
      }
      entry ??= { digest, bytes: 0, modes: {} };
      entry.authority = authority;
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
