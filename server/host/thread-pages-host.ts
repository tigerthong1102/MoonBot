// Modified for StartupBot.
import type { ThreadListGuards, WireBot } from "../../shared/wire.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { activeFlippedRegistry } from "../registry-dual.ts";
import type { RequestAuth } from "../request-auth.ts";
import { asksForThreadPages, createThreadPageRoutes } from "../routes/thread-pages.ts";
import type { BotRecord, Store } from "../store.ts";
import { createThreadDeletions } from "./thread-deletions.ts";

export interface ThreadPagesHostDeps {
  store: Pick<Store, "bot">;
  broadcast(frame: Record<string, unknown>): void;
  wireBot(bot: BotRecord): WireBot;
  visibleFor(auth: RequestAuth): VisibleSet;
  /** A conversation no list ever showed: made ahead and never used. */
  unlisted(threadId: string): boolean;
  /** A turn is about to start in it. One already running shows on the conversation itself (`busy`). */
  claimed(threadId: string): boolean;
  /** The conversations where handed work is parked on a person's answer. A card resting on the person, and work
   * waiting on teammates, show on the conversation itself (`activity`, `waitingForTeammates`). */
  awaitingAnswer(): Iterable<string>;
  /** The bot's conversations with a check-back or a wait armed. */
  armedThreads(botId: string): Iterable<string>;
}

export function createThreadPagesHost(deps: ThreadPagesHostDeps) {
  const deletions = createThreadDeletions({ broadcast: deps.broadcast, unlisted: deps.unlisted });
  const deletedAt = (botId: string, threadId: string): number | undefined =>
    deletions.deletedAt(botId, threadId) ?? activeFlippedRegistry()?.deletedThreadAt({ kind: "bot", id: botId }, threadId);
  const paging = new WeakSet<object>();
  const guardsFor = (botId: string): ThreadListGuards => {
    let armed: Set<string> | undefined;
    let parked: Set<string> | undefined;
    return {
      running: { has: (threadId) => deps.claimed(threadId) },
      waiting: { has: (threadId) => (parked ??= new Set(deps.awaitingAnswer())).has(threadId) },
      armed: { has: (threadId) => (armed ??= new Set(deps.armedThreads(botId))).has(threadId) },
    };
  };
  return {
    guardsFor,
    routes: createThreadPageRoutes({ store: deps.store, visibleFor: deps.visibleFor, wireBot: deps.wireBot, guardsFor, deletedAt }),
    /** The store's "thread.deleted" change. */
    noted: deletions.noted,
    /** An event stream as it opens: it pages its lists if its request says so. */
    opened(stream: object, url: URL): void {
      if (asksForThreadPages(url)) paging.add(stream);
    },
    /** Only streams subscribed to paged lists receive thread.deleted frames. */
    takes: (stream: object, kind: string): boolean => kind !== "thread.deleted" || paging.has(stream),
  };
}
