// Modified for StartupBot.
import type { HandoffView } from "../coordinator.ts";
import { STOPPED_BEFORE_RESUME, STOPPED_BEFORE_START, STOPPED_BY_USER, STOPPED_WITH_REQUEST, TURN_CUT } from "../runtime/types.ts";
import type { Message, Store, TaskRecord } from "../store.ts";

export const STOP_GRACE_MS = 60 * 60_000;

type FinishedTask = Pick<TaskRecord, "openedBy" | "closedBy" | "pinned" | "projectId" | "askedAt">;

export function closesOnResult(task: FinishedTask | undefined, openerBotId: string, ownerBotId: string): boolean {
  const openedBy = task?.openedBy;
  if (!task || !openedBy || task.closedBy || openedBy.botId !== openerBotId) return false;
  if (openedBy.kind === "work") return true;
  return openedBy.oneShot === true && openedBy.kind === undefined && ownerBotId !== openerBotId && !openedBy.burstId && !openedBy.roomLane
    && task.pinned !== true && task.projectId === undefined && task.askedAt === undefined;
}

export function archivesOnResult(task: Pick<TaskRecord, "openedBy" | "unread" | "activity" | "pinned" | "projectId">, waitArmed: boolean): boolean {
  const openedBy = task.openedBy;
  const handOff = openedBy?.kind === "work" ? workArchives(task) : openedBy?.oneShot === true && openedBy.kind === undefined;
  return handOff && task.unread !== true && task.activity !== "waiting-on-you" && !waitArmed;
}

function workArchives(task: Pick<TaskRecord, "openedBy" | "pinned" | "projectId">): boolean {
  return !task.openedBy?.roomLane && task.pinned !== true && task.projectId === undefined;
}

/** Whether a hand-off thread is in the archive because its work ended (the close and the archive are stamped at the same
 * moment), not because the person archived it. Only such a thread may be taken out of the archive. */
export function archivedOnResult(task: Pick<TaskRecord, "openedBy" | "closedBy" | "archivedAt">): boolean {
  return (task.openedBy?.oneShot === true || task.openedBy?.kind === "work") && task.archivedAt !== undefined
    && task.closedBy?.botId === task.openedBy.botId && task.closedBy.at === task.archivedAt;
}

type FinishStore = Pick<Store, "taskByThread" | "bot" | "setTaskClosedBy" | "patchTask">;

export function finishHandedThread(store: FinishStore, ownerBotId: string, threadId: string, openerBotId: string, now: number, waitArmed: boolean): void {
  const task = store.taskByThread(ownerBotId, threadId);
  if (!task || task.openedBy?.kind !== "work" || !closesOnResult(task, openerBotId, ownerBotId)) return;
  const archive = task.archivedAt === undefined && archivesOnResult(task, waitArmed);
  store.setTaskClosedBy(ownerBotId, threadId, { botId: openerBotId, name: store.bot(openerBotId)?.name ?? task.openedBy.name, at: now });
  if (archive) store.patchTask(ownerBotId, threadId, { archivedAt: now });
}

export function reopenHandedThread(store: Pick<Store, "patchTask" | "setTaskClosedBy">, ownerBotId: string, task: Pick<TaskRecord, "threadId" | "openedBy" | "closedBy" | "archivedAt">): void {
  if (!archivedOnResult(task)) return;
  store.patchTask(ownerBotId, task.threadId, { archivedAt: undefined });
  store.setTaskClosedBy(ownerBotId, task.threadId, null);
}

export function keepHandedThread(store: Pick<Store, "taskByThread" | "setTaskOpenedBy">, ownerBotId: string, threadId: string): void {
  const openedBy = store.taskByThread(ownerBotId, threadId)?.openedBy;
  if (!openedBy?.oneShot) return;
  const { oneShot: _oneShot, closesAt: _closesAt, ...kept } = openedBy;
  store.setTaskOpenedBy(ownerBotId, threadId, kept);
}

const STOPPED_WITH_IT: readonly string[] = [STOPPED_WITH_REQUEST, STOPPED_BEFORE_START, STOPPED_BEFORE_RESUME];

export function stoppedByPerson(
  child: Pick<HandoffView, "status" | "outcome" | "outcomeDetail">,
  parent?: Pick<HandoffView, "outcomeDetail" | "parentId">,
  node: (id: string) => Pick<HandoffView, "outcomeDetail" | "parentId"> | undefined = () => undefined,
): boolean {
  if (child.status !== "cancelled" || child.outcome !== "stopped") return false;
  let cause = child.outcomeDetail;
  let above = parent;
  for (let hops = 0; cause !== undefined && STOPPED_WITH_IT.includes(cause) && above && hops < 64; hops++) {
    cause = above.outcomeDetail;
    above = above.parentId ? node(above.parentId) : undefined;
  }
  return cause === STOPPED_BY_USER;
}

/** The causes the server gives the stops it makes itself, so none reads as the person's Stop. */
export const SYSTEM_STOP = {
  /** The bot was deleted, or its approval level was lowered in an emergency. */
  bot: "The bot's work was stopped by the server",
  dispatch: "The turn could not start",
  goal: "The goal this turn served ended",
  turn: TURN_CUT,
} as const;

export function opensAgain(message: Pick<Message, "role" | "threadPost" | "roomRequest">): boolean {
  return message.role === "user" || message.threadPost !== undefined || message.roomRequest?.phase === "request";
}

export interface HandedCloseDeps {
  store: FinishStore & Pick<Store, "bots" | "botByThread" | "setTaskOpenedBy" | "onChange">;
  /** Handed-off work is still live in the thread: queued, running, or parked on a question. */
  working(threadId: string): boolean;
  /** A wait `botId` set in the thread is still armed, or ended and its message not yet there. */
  waitArmed(botId: string, threadId: string): boolean;
  node?(id: string): Pick<HandoffView, "outcomeDetail" | "parentId"> | undefined;
  now?: () => number;
}

export interface HandedClose {
  ended(child: HandoffView, parent: HandoffView, problem: boolean): void;
  /** Something that held `botId`'s due threads, outside its threads, is gone: a wait it set fired, expired or was cancelled. */
  look(botId: string): void;
  dispose(): void;
}

export function createHandedClose(deps: HandedCloseDeps): HandedClose {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looking = false;
  let started = false;
  const due = new Map<string, Set<string>>();
  const index = (botId: string, threadId: string, on: boolean) => {
    const threads = due.get(botId) ?? new Set<string>();
    if (on) threads.add(threadId); else threads.delete(threadId);
    if (threads.size) due.set(botId, threads); else due.delete(botId);
  };
  const dueTask = (botId: string, threadId: string) => {
    const task = store.taskByThread(botId, threadId);
    if (task?.openedBy?.closesAt !== undefined) return task;
    index(botId, threadId, false);
    return undefined;
  };

  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const at = now();
    let next = Infinity;
    for (const [botId, threads] of due) {
      for (const threadId of threads) {
        const closesAt = dueTask(botId, threadId)?.openedBy!.closesAt;
        if (closesAt !== undefined && closesAt > at) next = Math.min(next, closesAt);
      }
    }
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => { timer = undefined; look(); arm(); }, next - at);
    timer.unref?.();
  };
  const unmark = (botId: string, task: TaskRecord) => {
    index(botId, task.threadId, false);
    const { closesAt: _closesAt, ...openedBy } = task.openedBy!;
    store.setTaskOpenedBy(botId, task.threadId, openedBy);
  };
  const finishWork = (owner: string, threadId: string, opener: string, at: number) => {
    const asked = store.taskByThread(owner, threadId)?.activity === "waiting-on-you";
    finishHandedThread(store, owner, threadId, opener, at, deps.waitArmed(owner, threadId));
    const task = store.taskByThread(owner, threadId);
    if (asked || !task?.openedBy || !task.closedBy || task.archivedAt !== undefined || !workArchives(task)) return;
    store.setTaskOpenedBy(owner, threadId, { ...task.openedBy, closesAt: at });
    index(owner, threadId, true);
  };
  const archiveClosedWork = (owner: string, task: TaskRecord, closedAt: number) => {
    if (task.archivedAt === undefined && workArchives(task) && !archivesOnResult(task, deps.waitArmed(owner, task.threadId))) return;
    const archive = task.archivedAt === undefined && workArchives(task);
    unmark(owner, task);
    if (archive) store.patchTask(owner, task.threadId, { archivedAt: closedAt });
  };
  const busy = (task: TaskRecord) => deps.working(task.threadId) || task.busy === true || task.activity === "working";
  const look = (botId?: string, threadId?: string) => {
    if (looking || !started) return;
    looking = true;
    try {
      const at = now();
      const owners = botId === undefined ? [...due.keys()] : [botId];
      for (const owner of owners) {
        for (const id of threadId === undefined ? [...due.get(owner) ?? []] : [threadId]) {
          const task = dueTask(owner, id);
          if (!task || task.openedBy!.closesAt! > at) continue;
          const opener = task.openedBy!.botId;
          if (task.openedBy!.kind === "work" && task.closedBy?.botId === opener) { if (!busy(task)) archiveClosedWork(owner, task, task.closedBy.at); continue; }
          if (!closesOnResult(task, opener, owner)) { unmark(owner, task); continue; }
          if (busy(task)) continue;
          if (task.openedBy!.kind === "work") {
            unmark(owner, task);
            finishWork(owner, task.threadId, opener, at);
            continue;
          }
          if (!archivesOnResult(task, deps.waitArmed(owner, task.threadId))) continue;
          unmark(owner, task);
          store.setTaskClosedBy(owner, task.threadId, { botId: opener, name: store.bot(opener)?.name ?? task.openedBy!.name, at });
          store.patchTask(owner, task.threadId, { archivedAt: at });
        }
      }
    } finally { looking = false; }
  };
  const dueOwner = (threadId: string) => {
    for (const [botId, threads] of due) if (threads.has(threadId)) return botId;
    return undefined;
  };

  const unsubscribe = store.onChange((change) => {
    if (change.type === "bot.deleted") { due.delete(change.botId); arm(); return; }
    if (looking || !started) return;
    if (change.type === "bot") { if (due.has(change.botId)) look(change.botId, change.threadId !== undefined && due.get(change.botId)!.has(change.threadId) ? change.threadId : undefined); return; }
    if (change.type !== "message" && change.type !== "message.patch") return;
    if (change.type === "message" && opensAgain(change.message)) {
      const botId = store.botByThread(change.threadId)?.id;
      const task = botId ? store.taskByThread(botId, change.threadId) : undefined;
      if (!botId || !task) return;
      if (task.openedBy?.closesAt !== undefined) { unmark(botId, task); arm(); }
      reopenHandedThread(store, botId, task);
      return;
    }
    const owner = dueOwner(change.threadId);
    if (owner !== undefined) look(owner, change.threadId);
  });
  const boot = setTimeout(() => {
    for (const bot of store.bots) for (const task of bot.tasks ?? []) if (task.openedBy?.closesAt !== undefined) index(bot.id, task.threadId, true);
    started = true;
    look();
    arm();
  }, 0);
  boot.unref?.();

  return {
    ended(child, parent, problem) {
      if (child.groupId || (child.status !== "completed" && child.status !== "failed" && child.status !== "cancelled")) return;
      if (child.status === "completed" && problem) return;
      const task = store.taskByThread(child.botId, child.threadId);
      if (!task?.openedBy || !closesOnResult(task, parent.botId, child.botId)) return;
      const stopped = stoppedByPerson(child, parent, deps.node);
      if (task.openedBy.kind === "work") {
        if (child.status === "completed" && !deps.working(child.threadId)) { finishWork(child.botId, child.threadId, parent.botId, now()); arm(); }
        return;
      }
      store.setTaskOpenedBy(child.botId, child.threadId, { ...task.openedBy, closesAt: now() + (stopped ? STOP_GRACE_MS : 0) });
      index(child.botId, child.threadId, true);
      look(child.botId, child.threadId);
      arm();
    },
    look(botId) { if (due.has(botId)) look(botId); },
    dispose() {
      unsubscribe();
      clearTimeout(boot);
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
