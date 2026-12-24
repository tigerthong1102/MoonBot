// Modified for StartupBot.
type Thread = { threadId: string };
const positions = new WeakMap<readonly Thread[], Map<string, number>>();

function index(tasks: readonly Thread[]): Map<string, number> {
  const at = new Map<string, number>();
  for (let i = 0; i < tasks.length; i++) {
    const id = tasks[i]!.threadId;
    if (!at.has(id)) at.set(id, i);
  }
  positions.set(tasks, at);
  return at;
}

/** Arbitrarily mutable lists can gain an earlier duplicate while a remembered position still matches. */
export function taskIn<T extends Thread>(tasks: readonly T[] | undefined, threadId: string): T | undefined {
  return tasks?.find((task) => task.threadId === threadId);
}

/** The Store replaces the list when its thread ids or their order change. Task contents may change in place. */
export function taskInSnapshot<T extends Thread>(tasks: readonly T[] | undefined, threadId: string): T | undefined {
  if (!tasks) return undefined;
  const at = (positions.get(tasks) ?? index(tasks)).get(threadId);
  return at === undefined ? undefined : tasks[at];
}

/** A matching cached position proves membership even when an earlier duplicate has appeared. */
export function threadPosition(tasks: readonly Thread[] | undefined, threadId: string): number | undefined {
  if (!tasks) return undefined;
  const previous = positions.get(tasks);
  if (!previous) return index(tasks).get(threadId);
  const at = previous.get(threadId);
  if (at !== undefined && tasks[at]?.threadId === threadId) return at;
  if (tasks.some((task) => task.threadId === threadId)) return index(tasks).get(threadId);
  return undefined;
}

export function hasThread(tasks: readonly Thread[] | undefined, threadId: string): boolean {
  return threadPosition(tasks, threadId) !== undefined;
}

export function busyThreads<T extends Thread & { busy?: boolean }>(tasks: readonly T[], claimed: { has(threadId: string): boolean }, counts: (task: T) => boolean): number {
  const firstBusy = new Map<string, boolean>();
  let count = 0;
  for (const task of tasks) {
    const id = task.threadId;
    const busy = firstBusy.get(id);
    if (busy === undefined) firstBusy.set(id, task.busy === true);
    if (((busy ?? task.busy) === true || claimed.has(id)) && counts(task)) count++;
  }
  return count;
}

export type ThreadOwnerKind = "bot" | "group";

export interface ThreadTaskOwner<Task extends Thread> {
  id: string;
  tasks?: readonly Task[];
}

const OWNER_CACHE_MAX = 50_000;

/** Tracked callers replace task lists when membership changes and invalidate the index after roster edits. */
export function createThreadOwnerIndex<Task extends Thread>(membership: "mutable" | "tracked" = "mutable") {
  type Owner = ThreadTaskOwner<Task>;
  type Hit = { kind: ThreadOwnerKind; owner: Owner };
  const remembered = new Map<string, Hit[]>();
  let lastBots: readonly Owner[] | undefined;
  let lastGroups: readonly Owner[] | undefined;
  let botCount = 0;
  let groupCount = 0;
  const lookup = membership === "tracked" ? taskInSnapshot : taskIn;

  return {
    invalidate() { remembered.clear(); },
    visit(bots: readonly Owner[], groups: readonly Owner[], threadId: string,
          onMatch: (kind: ThreadOwnerKind, ownerId: string, task: Task) => void): void {
      if (bots !== lastBots || groups !== lastGroups || bots.length !== botCount || groups.length !== groupCount) {
        remembered.clear();
        lastBots = bots;
        lastGroups = groups;
        botCount = bots.length;
        groupCount = groups.length;
      }
      const known = remembered.get(threadId);
      if (known) {
        for (const { kind, owner } of known) {
          const task = lookup(owner.tasks, threadId);
          if (task) onMatch(kind, owner.id, task);
        }
        return;
      }
      const hits: Hit[] = [];
      function scan(owners: readonly Owner[], kind: ThreadOwnerKind) {
        for (const owner of owners) {
          const task = lookup(owner.tasks, threadId);
          if (!task) continue;
          if (membership === "tracked") hits.push({ kind, owner });
          onMatch(kind, owner.id, task);
        }
      }
      scan(bots, "bot");
      scan(groups, "group");
      if (!hits.length) return;
      if (remembered.size >= OWNER_CACHE_MAX) remembered.clear();
      remembered.set(threadId, hits);
    },
  };
}
