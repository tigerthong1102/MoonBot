import { createHash } from "node:crypto";
import type { TwinReceiptFingerprint } from "../desktop-twin-provenance.ts";
import type { ReviewedTwinSource } from "../ai-twin-lesson-sources.ts";
import { MAX_TWIN_LESSONS } from "../ai-twin-lessons.ts";

type Entry = { stamp: string; thread: string; message: string; anchors: TwinReceiptFingerprint[]; expires: number };

function proofKey(source: ReviewedTwinSource) {
  return createHash("sha256").update(JSON.stringify([source.digest, source.questions ?? []])).digest("hex");
}

export function createSavedDesktopProofs() {
  const entries = new Map<string, Entry>();
  return {
    clear() { entries.clear(); },
    forget(thread: string) { for (const [key, entry] of entries) if (entry.thread === thread) entries.delete(key); },
    anchors(source: ReviewedTwinSource, stamp: string) {
      const key = proofKey(source);
      const entry = entries.get(key);
      if (!entry) return;
      if (entry.expires <= Date.now() || entry.stamp !== stamp || entry.thread !== source.thread || entry.message !== source.message) {
        entries.delete(key);
        return;
      }
      return entry.anchors;
    },
    remember(source: ReviewedTwinSource, stamp: string, anchors: TwinReceiptFingerprint[]) {
      if (!anchors.some(row => row.id === source.message)) return;
      const key = proofKey(source);
      if (!entries.has(key) && entries.size >= MAX_TWIN_LESSONS) entries.delete(entries.keys().next().value!);
      entries.set(key, { stamp, thread: source.thread, message: source.message, anchors, expires: Date.now() + 60_000 });
    },
  };
}
