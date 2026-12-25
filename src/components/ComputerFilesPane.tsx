// Modified for StartupBot.
import { FileText, FolderOpen } from "lucide-react";
import { useStoreSelector, useStoreDispatch } from "@/state/store-select";
import { useMemo, useState } from "react";
import { visibleMessages, type Bot } from "@/state/store";
import { useDesktopCapabilities } from "./DesktopCapabilities";
import { collectMessageFiles, fileIdentity, splitMessageAttachments, type GalleryFile } from "./AttachmentGallery";
import { AttachedFileChip, type MessageAttachmentContext } from "./AttachmentPreview";
import { prependComposerDraft } from "@/lib/drafts";
import { shortPath } from "@/lib/short-path";
import { t } from "@/lib/i18n";
import { ImportReviewNotes } from "./ImportReviewNotes";
import { LocalSimulatorPane } from "./LocalSimulatorPane";
import { LocalTerminalPane } from "./LocalTerminalPane";
import { openBotSettings } from "./bot-panel/panel-link";

const MAX_FILES = 20;

function recentChanges(bot: Bot, limit: number) {
  const seen = new Set<string>();
  const files: { path: string; messageId: string; turn?: string }[] = [];
  const messages = visibleMessages(bot);
  for (let index = messages.length - 1; index >= 0 && files.length < limit; index -= 1) {
    const digestFiles = messages[index]!.digest?.files;
    if (!digestFiles) continue;
    for (const path of digestFiles.deleted) seen.add(path);
    for (const path of [...digestFiles.added, ...digestFiles.changed]) {
      if (seen.has(path)) continue;
      seen.add(path);
      files.push({ path, messageId: messages[index]!.id, turn: messages[index]!.digest?.turnId });
      if (files.length >= limit) break;
    }
  }
  return files;
}

export function recentChangedFiles(bot: Bot, limit = MAX_FILES) { return recentChanges(bot, limit).map(change => change.path); }

interface SharedFile {
  file: GalleryFile;
  message: MessageAttachmentContext;
}

/**
 * Security: a digest records changes, not permission to read; reuse only a visible reply's existing file grant, with
 * its URL spelling and message id for the server to validate.
 */
export function sharedFileReferences(bot: Bot): Map<string, SharedFile> {
  const references = new Map<string, SharedFile>();
  const task = bot.tasks?.find((candidate) => candidate.threadId === bot.threadId);
  const cwd = task?.cwd === undefined ? bot.cwd : task.cwd;
  const windows = cwd && (/^[a-z]:[\\/]/i.test(cwd) || cwd.startsWith("\\\\"));
  const spelling = (path: string) => windows ? path.replace(/\\/g, "/") : path;
  const prefix = typeof cwd === "string" ? `${spelling(cwd).replace(/\/+$/, "")}/` : undefined;
  for (const message of [...visibleMessages(bot)].reverse()) {
    if (message.role !== "bot" || message.kind !== "text") continue;
    const attached = splitMessageAttachments(message.attachments);
    const files = [
      ...attached.files,
      ...collectMessageFiles(message.text ?? "", [...attached.images, ...attached.files.map((file) => file.path)]),
    ];
    for (const file of files) {
      const identity = file.private ? file.path : fileIdentity(file.path);
      const reference = {
        file,
        message: { threadId: bot.threadId, messageId: message.id, botOutput: true },
      };
      // Security: only an absolute link beneath that exact folder matches; never guess by basename.
      const path = spelling(identity);
      // Windows drive and UNC prefixes are case-insensitive.
      const inFolder = prefix && (windows
        ? path.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
        : path.startsWith(prefix));
      const keys = [identity, ...(inFolder ? [path.slice(prefix.length)] : [])];
      if (identity.startsWith("./")) keys.push(identity.replace(/^(\.\/)+/, ""));
      for (const key of keys) if (!references.has(key)) references.set(key, reference);
    }
  }
  return references;
}

function splitPath(path: string): { name: string; folder: string } {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut < 0 ? { name: path, folder: "" } : { name: path.slice(cut + 1), folder: path.slice(0, cut) };
}

export function ComputerFilesPane({ bot }: { bot: Bot }) {
  const dispatch = useStoreDispatch();
  const [query, setQuery] = useState("");
  const [added, setAdded] = useState("");
  const { capabilities } = useDesktopCapabilities();
  const home = capabilities.host.homeDir;
  const task = bot.tasks?.find((candidate) => candidate.threadId === bot.threadId);
  const pinned = task?.cwd;
  const cwd = pinned === undefined ? bot.cwd : pinned;
  const group = useStoreSelector(s => s.groups.find(candidate => candidate.id === s.selectedId));
  const cloudHome = useStoreSelector(s => s.config?.cloudHome);
  const draft = group ? `group:${group.id}:${group.threadId}` : `bot:${bot.id}:${bot.threadId}`;
  const criterion = query.trim().toLocaleLowerCase();
  const files = useMemo(() => recentChanges(bot, criterion ? Infinity : MAX_FILES).filter(change => change.path.toLocaleLowerCase().includes(criterion)).slice(0, MAX_FILES), [bot, criterion]);
  const shared = useMemo(() => sharedFileReferences(bot), [bot.messages, bot.activeLeafId, bot.threadId, bot.tasks, bot.cwd]);
  return (
    <div className="flex-1 overflow-y-auto px-5 pb-5" data-testid="computer-files">
      <div className="mt-2 rounded-xl bg-card p-4">
        <div className="text-[13px] font-medium text-ink">{t("computer.files.folder")}</div>
        <div className="mt-2 flex items-center gap-2">
          <FolderOpen size={15} className="shrink-0 text-ink-secondary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink" title={cwd ?? undefined}>
            {cwd ? shortPath(cwd, home) : cwd === null ? t("computer.files.homeFolder") : t("computer.files.privateFolder", { name: bot.name })}
          </span>
          <button
            type="button"
            onClick={() => {
              dispatch({ type: "toggleComputer", open: false });
              openBotSettings(dispatch, "access", { page: "folder" });
            }}
            className="shrink-0 rounded-lg bg-control px-2.5 py-1 text-[12px] text-ink hover:bg-raised-hover"
          >
            {t(pinned === undefined ? "computer.files.changeFolder" : "computer.files.changeDefaultFolder")}
          </button>
        </div>
        {pinned !== undefined && <p className="mt-2 text-[12px] leading-5 text-ink-secondary">{t("computer.files.pinnedFolderHint")}</p>}
      </div>
      <ImportReviewNotes key={draft} draft={draft} />
      {typeof window !== "undefined" && window.ogb?.platform === "darwin" && window.ogb.localSimulator && !cloudHome && !window.ogb.remoteClient?.active && <LocalSimulatorPane key={"sim-" + bot.threadId} bridge={window.ogb.localSimulator} />}
      {typeof window !== "undefined" && window.ogb?.localTerminal && !cloudHome && !window.ogb.remoteClient?.active && window.ogb.platform !== "win32" && <LocalTerminalPane key={bot.threadId} bridge={window.ogb.localTerminal} />}
      <div className="mt-3 rounded-xl bg-card p-4">
        <div className="text-[13px] font-medium text-ink">{t("computer.files.recent")}</div>
        <input type="search" aria-label={t("computer.files.find")} placeholder={t("computer.files.find")} value={query} onChange={event => setQuery(event.target.value)} className="my-2 w-full rounded-lg bg-inset px-3 py-2 text-sm" />
        {files.length === 0 ? (
          <p className="mt-2 text-[12px] leading-5 text-ink-secondary">{criterion ? t("computer.files.noMatches") : t("computer.files.empty", { name: bot.name })}</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1">
            {files.map(({ path, messageId, turn }) => {
              const { name, folder } = splitPath(path);
              const reference = shared.get(path);
              return (
                <li key={path} className="min-w-0 rounded-lg py-1" title={path}>
                  {reference ? (
                    <AttachedFileChip
                      key={`${reference.message.threadId}:${reference.message.messageId}:${reference.file.path}`}
                      file={{ ...reference.file, name }}
                      message={reference.message}
                      linked={reference.file.linked}
                      className="w-full max-w-none"
                    />
                  ) : (
                    <div className="flex min-w-0 items-center gap-2 px-2.5 py-2" title={t("computer.files.notSharedHint")}>
                      <FileText size={14} className="shrink-0 text-ink-secondary" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{name}</span>
                      <span className="shrink-0 text-[11px] text-ink-tertiary">{t("computer.files.notShared")}</span>
                    </div>
                  )}
                  {reference && <button type="button" className="px-2.5 text-xs text-accent" onClick={() => {
                    prependComposerDraft(draft, t("computer.files.reference", { path: reference.file.path }));
                    setAdded(path);
                  }}>{t(added === path ? "computer.files.added" : "computer.files.addDraft")}</button>}
                  {turn && <button type="button" className="px-2.5 text-xs text-accent" title={turn} onClick={() => {
                    dispatch({ type: "focusMessage", threadId: bot.threadId, messageId });
                  }}>{t("computer.files.turnEvidence")}</button>}
                  {folder && <div className="mt-1 truncate px-2.5 text-[11px] text-ink-tertiary">{shortPath(folder, home)}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
