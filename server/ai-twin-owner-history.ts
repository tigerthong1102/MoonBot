import type { Message } from "./store.ts";

export interface TwinOwnerHistoryCursor { source: "memory" | "sqlite"; position: number }
export interface TwinOwnerHistoryPage { messages: readonly Message[]; restarted?: boolean; next?: TwinOwnerHistoryCursor }

interface Progress {
  actors: Set<string>;
  linear?: { last: string | null; users: Set<string> };
  cursor?: TwinOwnerHistoryCursor;
  complete?: boolean;
  unsupported?: boolean;
}

export function collectTwinHistoryActors(messages: readonly Message[], actors: Set<string>): boolean {
  for (const line of messages) {
    // Cards, automations, peers and webhooks need the full dynamic authority check.
    if (!line || !line.id || !["user", "bot", "system"].includes(line.role) || !["text", "compaction"].includes(line.kind)
      || line.card || line.peerAsk || line.automation || line.webhookPost || line.routineRun || (line.role === "user" && !line.sender?.id)) return false;
    if (line.sender?.id) {
      if (typeof line.sender.id !== "string" || line.sender.id.length > 160) return false;
      actors.add(line.sender.id);
      if (actors.size > 64) return false;
    }
  }
  return true;
}

export function createTwinOwnerHistoryCheckpoints() {
  const sources = new Map<string, Progress>();
  return {
    clear: () => sources.clear(),
    forget: (thread: string) => sources.delete(thread),
    retain(selected: ReadonlySet<string>) { for (const thread of sources.keys()) if (!selected.has(thread)) sources.delete(thread); },
    actors: (thread: string) => sources.get(thread)?.complete ? sources.get(thread)!.actors : undefined,
    linear: (thread: string) => sources.get(thread)?.complete ? sources.get(thread)?.linear : undefined,
    known: (thread: string) => sources.has(thread),
    complete: (thread: string) => sources.get(thread)?.complete === true,
    check(thread: string, read: (cursor: TwinOwnerHistoryCursor | undefined, limit: number) => TwinOwnerHistoryPage | null,
      authorize: (actors: ReadonlySet<string>) => boolean, budget?: { remainingMessages: number }): "ready" | "denied" | "scanning" | "incomplete" {
      let progress = sources.get(thread);
      if (!progress) { progress = { actors: new Set(), linear: { last: null, users: new Set() } }; sources.set(thread, progress); }
      if (progress.unsupported) return "incomplete";
      const deadline = performance.now() + 8;
      for (let pages = 0; !progress.complete && pages < 4; pages++) {
        const limit = Math.min(128, budget?.remainingMessages ?? 128);
        if (limit <= 0) return "scanning";
        const page = read(progress.cursor, limit);
        if (!page) { progress.unsupported = true; return "incomplete"; }
        if (page.restarted) {
          progress.actors.clear();
          progress.linear = { last: null, users: new Set() };
        }
        if (budget) budget.remainingMessages -= page.messages.length;
        if (!collectTwinHistoryActors(page.messages, progress.actors)) { progress.unsupported = true; return "incomplete"; }
        // Keep only IDs. Every owner text is reloaded for conflict checks, including replies
        // to earlier pages. A fork or an unresolved reply needs the full active-path reader.
        for (const line of page.messages) {
          const linear = progress.linear;
          if (!linear) break;
          if (line.id.length > 160 || line.kind !== "text" || line.parentId !== linear.last ||
            (line.role === "user" && ((line.replyToId && !linear.users.has(line.replyToId)) || linear.users.size >= 128))) {
            delete progress.linear;
            break;
          }
          if (line.role === "user") linear.users.add(line.id);
          linear.last = line.id;
        }
        progress.cursor = page.next;
        progress.complete = !page.next;
        if (!progress.complete && performance.now() >= deadline) break;
      }
      if (!progress.complete) return "scanning";
      return authorize(progress.actors) ? "ready" : "denied";
    },
  };
}
