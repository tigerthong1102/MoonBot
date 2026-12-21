// Modified for StartupBot.
// Task workspace retention can remove a hand-written node_modules or a venv containing a person's script.
// A desktop workspace can also be the person's project. Destructive retention requires an explicit opt-in.
import { cleanupStaleAttachmentPartials } from "../attachments.ts";
import type { BotRecord } from "../store.ts";
import { sweepTaskWorkspaceBuildFolders } from "../task-workspace-retention.ts";
import { sweepThreadEventLogs } from "../thread-retention.ts";

export const THREAD_LOG_RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;
export const TASK_WORKSPACE_RETENTION_ENV = "OMB_TASK_WORKSPACE_RETENTION";

/** The task workspaces' sweep runs only when OMB_TASK_WORKSPACE_RETENTION is 1, on, true or yes. */
export function taskWorkspaceRetentionOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "on", "true", "yes"].includes(env[TASK_WORKSPACE_RETENTION_ENV]?.trim().toLowerCase() ?? "");
}

export interface StartUpkeepDeps {
  bots: () => ReadonlyArray<Pick<BotRecord, "id" | "tasks">>;
  retentionDays: () => number | null;
  busy: (botId: string, threadId: string) => boolean;
  openDirectHandoff: (threadId: string) => boolean;
  cleanupPartials?: () => number;
  caches?: { start(busy: () => boolean): void };
  enginesLive?: () => boolean;
  sweepLogs?: typeof sweepThreadEventLogs;
  sweepWorkspaces?: (candidates: Parameters<typeof sweepTaskWorkspaceBuildFolders>[0]) => string[] | Promise<string[]>;
  /** Whether the task workspaces' sweep runs; taskWorkspaceRetentionOn by default (off). */
  workspaceRetention?: () => boolean;
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

export function startUpkeep(deps: StartUpkeepDeps): void {
  const sweepLogsNow = () => {
    const retentionDays = deps.retentionDays();
    if (retentionDays === null) return;
    const candidates = deps.bots().flatMap((bot) => (bot.tasks ?? []).map((task) => ({
      threadId: task.threadId,
      closedAt: task.closedBy?.at ?? null,
      archivedAt: task.archivedAt ?? null,
      unread: task.unread === true,
      busy: deps.busy(bot.id, task.threadId),
      openDirectHandoff: deps.openDirectHandoff(task.threadId),
    })));
    const swept = (deps.sweepLogs ?? sweepThreadEventLogs)(candidates, retentionDays);
    if (swept > 0) console.log(`[retention] removed event logs for ${swept} idle thread(s) past ${retentionDays} day(s)`);
  };
  // Read lazily: the removals before a thread's turn take time, and a thread that wakes meanwhile must read busy.
  function* workspaceCandidates() {
    for (const bot of deps.bots()) {
      for (const task of bot.tasks ?? []) {
        const botId = bot.id, threadId = task.threadId;
        const current = () => deps.bots().find((one) => one.id === botId)?.tasks?.find((one) => one.threadId === threadId);
        yield {
          botId,
          threadId,
          // The same workspace can wake while its walk yields or a previous folder is being removed.
          // Model changes replace task objects; a task no longer registered is not this sweep's to remove.
          get lastActiveAt() { const latest = current(); return latest ? Math.max(latest.updatedAt ?? latest.createdAt ?? 0, latest.closedBy?.at ?? 0, latest.archivedAt ?? 0) : Infinity; },
          get unread() { return current()?.unread === true; },
          get busy() { return deps.busy(botId, threadId); },
          get openDirectHandoff() { return deps.openDirectHandoff(threadId); },
        };
      }
    }
  }
  let sweepingWorkspaces = false;
  const sweepWorkspacesNow = async () => {
    if (sweepingWorkspaces || !(deps.workspaceRetention ?? taskWorkspaceRetentionOn)()) return;
    sweepingWorkspaces = true;
    try {
      const removed = await (deps.sweepWorkspaces ?? ((c) => sweepTaskWorkspaceBuildFolders(c)))(workspaceCandidates());
      if (removed.length > 0) console.log(`[retention] removed ${removed.length} dependency folder(s) from idle task workspaces`);
    } finally {
      sweepingWorkspaces = false;
    }
  };
  const sweepAll = () => {
    try {
      sweepLogsNow();
    } catch (error) {
      console.warn(`thread event log retention sweep failed: ${reason(error)}`);
    }
    sweepWorkspacesNow().catch((error: unknown) => console.warn(`task workspace retention sweep failed: ${reason(error)}`));
  };
  setImmediate(() => {
    try {
      const reclaimed = (deps.cleanupPartials ?? cleanupStaleAttachmentPartials)();
      if (reclaimed > 0) console.log(`reclaimed ${reclaimed} abandoned upload partial(s)`);
    } catch (error) {
      console.warn(`attachments: startup partial cleanup failed: ${reason(error)}`);
    }
    sweepAll();
  });
  setInterval(sweepAll, THREAD_LOG_RETENTION_SWEEP_MS).unref();
  // Busy: a turn runs, or an engine process lives on between turns (a kept-warm engine, the MCP servers it started), which
  // may run a program out of a cache entry.
  deps.caches?.start(() => (deps.enginesLive?.() ?? false) || deps.bots().some((bot) => (bot.tasks ?? []).some((task) => deps.busy(bot.id, task.threadId))));
}
