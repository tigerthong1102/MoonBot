// Modified for StartupBot.
import type { BotLibrary } from "../../../shared/bot-library";
import { t } from "@/lib/i18n";
import { visibleMessages, type Bot, type Message } from "@/state/store";
import { fileIdentity, linkedFiles, splitMessageAttachments, type GalleryFile } from "../AttachmentGallery";
import { recentChangedFiles, sharedFileReferences } from "../ComputerFilesPane";

interface Made { threadId: string; messageId: string; at: number }
export interface LibraryPage extends Made { title: string; url: string }
export interface LibraryApp extends Made { title: string }
export interface LibraryFile extends Made { file: GalleryFile }

export interface LibraryItems {
  pages: LibraryPage[];
  apps: LibraryApp[];
  shared: LibraryFile[];
  /** Files no reply shared, as paths: the ones the open conversation changed, then the ones in the bot's conversation
   * folders. */
  unshared: string[];
}

function fileKey({ file, threadId }: LibraryFile): string {
  const path = file.private ? file.path : fileIdentity(file.path);
  return /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) ? path : JSON.stringify([threadId, path]);
}

export function libraryItems(bot: Bot, messages: readonly Message[] = visibleMessages(bot)): LibraryItems {
  const pages: LibraryPage[] = [];
  const apps: LibraryApp[] = [];
  const seenPages = new Set<string>();
  for (const message of [...messages].reverse()) {
    const made = { threadId: bot.threadId, messageId: message.id, at: message.at };
    const page = message.publishedPage;
    if (page?.state === "live" && page.url && !seenPages.has(page.url)) {
      seenPages.add(page.url);
      pages.push({ ...made, title: page.title || page.url, url: page.url });
    }
    if (message.kind === "app" && message.app?.doc) apps.push({ ...made, title: message.app.title });
  }
  const references = sharedFileReferences(bot);
  const at = new Map(messages.map((message) => [message.id, message.at]));
  const shared: LibraryFile[] = [];
  const seenFiles = new Set<string>();
  for (const reference of references.values()) {
    if (seenFiles.has(reference.file.path)) continue;
    seenFiles.add(reference.file.path);
    shared.push({ ...reference.message, at: at.get(reference.message.messageId) ?? 0, file: reference.file });
  }
  const unshared = recentChangedFiles(bot).filter((path) => !references.has(path));
  return { pages, apps, shared, unshared };
}

function sharedFiles(replies: BotLibrary["files"]): LibraryFile[] {
  return replies.flatMap((reply) => {
    const attached = splitMessageAttachments(reply.attachments);
    const files = [...attached.files, ...linkedFiles(reply.links, [...attached.images, ...attached.files.map((file) => file.path)])];
    return files.map((file) => ({ threadId: reply.threadId, messageId: reply.messageId, at: reply.at, file }));
  });
}

function newestOnce<T extends Made>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.sort((a, b) => b.at - a.at).filter((item) => {
    const id = key(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function knownThreads(bot: Pick<Bot, "threadId" | "tasks">): Set<string> {
  return new Set([bot.threadId, ...(bot.tasks ?? []).map((task) => task.threadId)]);
}

export function allLibraryItems(bot: Bot, local: LibraryItems, remote: BotLibrary | null): LibraryItems {
  if (!remote) return local;
  const known = knownThreads(bot), loaded = new Set(bot.messages.map((message) => message.id));
  const keep = (item: Made) => known.has(item.threadId) && !(item.threadId === bot.threadId && loaded.has(item.messageId));
  const shared = newestOnce([...local.shared, ...sharedFiles(remote.files.filter(keep))], fileKey);
  const listed = new Set(shared.map((item) => fileIdentity(item.file.path)));
  const unshared = [...local.unshared, ...(remote.folderFiles ?? []).filter((file) => known.has(file.threadId)).map((file) => file.path)]
    .filter((path) => {
      const id = fileIdentity(path);
      if (listed.has(id)) return false;
      listed.add(id);
      return true;
    });
  return {
    pages: newestOnce([...local.pages, ...remote.pages.filter(keep)], (page) => page.url),
    apps: newestOnce([...local.apps, ...remote.apps.filter(keep)], (app) => app.messageId),
    shared,
    unshared,
  };
}

export function threadLabel(bot: Pick<Bot, "threadId" | "mainThreadId" | "tasks">, threadId: string, threadsShown: boolean): string | undefined {
  if (knownThreads(bot).size < 2) return undefined;
  if (!threadsShown && threadId === bot.mainThreadId) return t("sidebar.bot.simple.mainThread");
  return bot.tasks?.find((task) => task.threadId === threadId)?.title || t("task.newShort");
}
