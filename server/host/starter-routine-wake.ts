// Modified for StartupBot.
import type { Coordinator } from "../coordinator.ts";
import { routineBots as botsOf } from "../routine-lanes.ts";
import { conversationLanguage, serverLine, type ServerLineKey } from "../server-lines.ts";
import type { Store } from "../store.ts";
import type { StarterAwake } from "./starter-awake.ts";

export const PAUSED_RUN_ROUTINE_TURNS_ONLY = true;

export interface RoutineLike { id?: string; botId: string; botIds?: string[]; name: string; enabled: boolean; target?: string; delivery?: string }

/** A run as much as `refusal` reads: a webhook's or app event's (and a wait's follow-up) has trigger source "webhook". */
export interface RunLike { botId: string; routineId: string; manual: boolean; byPerson?: true; triggerSource?: string }

export interface StarterRoutineWake {
  running(botId: string, name: string): void;
  saved(item: RoutineLike | null | undefined): void;
  emitted(payload: { kind?: unknown; routine?: unknown; webhook?: unknown; trigger?: unknown; [other: string]: unknown }): void;
  /** The paused line a run of a bot the plan's limit paused is refused with under the owner's options; null: it runs. */
  refusal(run: RunLike): string | null;
}

const runsTheBot = (item: RoutineLike) => item.enabled && (item.target ?? "bot") === "bot" && item.delivery !== "post";

export function routineBots(items: Iterable<RoutineLike>): Set<string> {
  const bots = new Set<string>();
  for (const item of items) if (runsTheBot(item)) for (const botId of botsOf(item)) bots.add(botId);
  return bots;
}

export function workInFlight(deps: {
  conversations(botId: string): readonly string[];
  turnActive(botId: string): boolean;
  conversationBusy(botId: string, threadId: string): boolean;
  coordinator: Pick<Coordinator, "outstandingFor" | "activeDirect" | "parkedFor">;
  checkBacks(botId: string, threadId: string): number;
  waits(botId: string): number;
}): (botId: string) => boolean {
  return (botId) => deps.turnActive(botId) || deps.coordinator.parkedFor(botId).length > 0 || deps.waits(botId) > 0
    || deps.conversations(botId).some((threadId) => deps.conversationBusy(botId, threadId) || deps.coordinator.outstandingFor(threadId).length > 0
      || deps.coordinator.activeDirect(threadId) || deps.checkBacks(botId, threadId) > 0);
}

export function createStarterRoutineWake(deps: {
  awake: StarterAwake;
  routines(): Iterable<RoutineLike>;
  triggers(): Iterable<RoutineLike>;
  busy(botId: string): boolean;
  held(botId: string): boolean;
  store: Pick<Store, "bot" | "appendMessage">;
}): StarterRoutineWake {
  const counted = (): RoutineLike[] => [...deps.routines(), ...(PAUSED_RUN_SCHEDULES_ONLY ? [] : deps.triggers())];
  deps.awake.useRoutines({ routineBots: () => routineBots(counted()), busy: deps.busy, held: deps.held });
  const tell = (botId: string, key: ServerLineKey, params: Record<string, string | number>) => {
    const bot = deps.store.bot(botId);
    if (bot) deps.store.appendMessage(bot.threadId, { role: "bot", kind: "activity", tool: { name: `notice: ${serverLine(conversationLanguage(bot.threadId), key, params)}`, ok: true } });
  };
  const name = (botId: string) => deps.store.bot(botId)?.name ?? "";
  const apply = (botId: string, routine: string, run: boolean) => {
    if (deps.held(botId) || !deps.awake.isPaused(botId)) return;
    const done = deps.awake.wakeForRoutine(botId, run), limit = deps.awake.limit() ?? 0;
    if (done.kind === "woke") tell(botId, "server.starter.routineWoke", { bot: name(botId), routine, out: name(done.out), limit });
    else if (done.kind === "ran" && done.first) tell(botId, "server.starter.routineRanPaused", { bot: name(botId), routine, limit });
  };
  const saved = (item: RoutineLike | null | undefined) => {
    if (item && runsTheBot(item)) for (const botId of botsOf(item)) apply(botId, item.name, false);
  };
  return {
    running: (botId, routine) => apply(botId, routine, true),
    saved,
    emitted(payload) {
      const item = payload.kind === "routine" ? payload.routine : PAUSED_RUN_SCHEDULES_ONLY ? null
        : payload.kind === "webhook" ? payload.webhook : payload.kind === "app-trigger" ? payload.trigger : null;
      if (item && typeof item === "object") saved(item as RoutineLike);
    },
    refusal(run) {
      if (deps.held(run.botId) || !deps.awake.isPaused(run.botId)) return null;
      const bot = deps.store.bot(run.botId), line = () => serverLine(conversationLanguage(bot?.threadId ?? ""), "server.botPaused", { limit: deps.awake.limit() ?? 0 });
      if (PAUSED_RUN_SCHEDULES_ONLY && run.triggerSource === "webhook") return line();
      const item = [...deps.routines(), ...deps.triggers()].find((each) => each.id === run.routineId);
      if (PAUSED_RUN_ROUTINE_TURNS_ONLY && (run.manual || run.byPerson) && !(item && runsTheBot(item))) return line();
      return null;
    },
  };
}

export const PAUSED_RUN_SCHEDULES_ONLY = false;
