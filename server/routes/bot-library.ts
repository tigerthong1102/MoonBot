// Modified for StartupBot.
import { join } from "node:path";

import type { BotLibrary } from "../../shared/bot-library.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { listFolderFiles } from "../bot-folder-files.ts";
import { collectBotFileInventory, collectBotLibrary, type BotLibraryRows } from "../bot-library.ts";
import type { PublishedPageRecord } from "../pages/store.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import { TASK_WORKSPACES_DIR } from "../workspace.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BotLibraryRouteDeps {
  bot(id: string): { id: string; threadId: string; hidden?: boolean; tasks?: ReadonlyArray<{ threadId: string }> } | null | undefined;
  visibleFor(auth: RequestAuth): Pick<VisibleSet, "bot" | "thread">;
  pages(): readonly PublishedPageRecord[];
  rows?: BotLibraryRows;
  /** Where each conversation keeps its files; the conversation's own folder under task-workspaces when unset. */
  folder?(botId: string, threadId: string): string;
}

const LIBRARY = /^\/api\/bots\/([\w-]+)\/library(\/inventory)?$/;

/** GET /api/bots/:id/library: the pages, apps and files the bot made in all of its conversations, and the files in their
 * folders (shared/bot-library.ts).
 * Security: only conversations this viewer can read are searched, so on a Team Cloud another person's private
 * conversation names nothing here; a bot they cannot see reads as one that does not exist. */
export function createBotLibraryRoutes(deps: BotLibraryRouteDeps): RouteHandler {
  return async ({ res, path, method, auth, json }) => {
    const match = method === "GET" ? LIBRARY.exec(path) : null;
    if (!match) return PASS;
    const bot = deps.bot(match[1]!), visible = deps.visibleFor(auth);
    if (!bot || !visible.bot(bot.id) || (match[2] && bot.hidden === true)) return json(res, 404, { error: "no such bot" });
    const threadIds = [...new Set([bot.threadId, ...(bot.tasks ?? []).map((task) => task.threadId)])].filter((threadId) => visible.thread(threadId));
    if (match[2]) {
      res.setHeader("cache-control", "private, no-store");
      return json(res, 200, collectBotFileInventory({ threadIds, ...(deps.rows ? { rows: deps.rows } : {}) }));
    }
    const folder = deps.folder ?? ((botId: string, threadId: string) => join(TASK_WORKSPACES_DIR, botId, threadId));
    // Match the owner page route before sorting, deduplication and the per-library limit.
    // A visible source conversation alone does not grant access to its private publication.
    const pages = deps.pages();
    const visiblePages = ownerOrAdmin(auth) ? pages : pages.filter(page => page.visibility === undefined || page.visibility === "public");
    const library = collectBotLibrary({ botId: bot.id, threadIds, pages: visiblePages, ...(deps.rows ? { rows: deps.rows } : {}) });
    return json(res, 200, { ...library, folderFiles: await listFolderFiles(threadIds.map((threadId) => ({ threadId, dir: folder(bot.id, threadId) }))) } satisfies BotLibrary);
  };
}
