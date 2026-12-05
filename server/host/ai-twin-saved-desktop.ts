import type { TwinReceiptFingerprint } from "../desktop-twin-provenance.ts";
import type { TwinExampleSource } from "../ai-twin-lesson-sources.ts";
import { MAX_TWIN_LESSONS } from "../ai-twin-lessons.ts";

type Entry = { stamp: string; thread: string; message: string; anchors: TwinReceiptFingerprint[]; expires: number };

export function createSavedDesktopProofs() {
  const entries = new Map<string, Entry>();
  return {
    clear() { entries.clear(); },
    forget(thread: string) { for (const [key, entry] of entries) if (entry.thread === thread) entries.delete(key); },
    anchors(source: TwinExampleSource, stamp: string) {
      const entry = entries.get(source.digest);
      if (!entry) return;
      if (entry.expires <= Date.now() || entry.stamp !== stamp || entry.thread !== source.thread || entry.message !== source.message) {
        entries.delete(source.digest);
        return;
      }
      return entry.anchors;
    },
    remember(source: TwinExampleSource, stamp: string, anchors: TwinReceiptFingerprint[]) {
      if (!anchors.some(row => row.id === source.message)) return;
      if (!entries.has(source.digest) && entries.size >= MAX_TWIN_LESSONS) entries.delete(entries.keys().next().value!);
      entries.set(source.digest, { stamp, thread: source.thread, message: source.message, anchors, expires: Date.now() + 60_000 });
    },
  };
}
