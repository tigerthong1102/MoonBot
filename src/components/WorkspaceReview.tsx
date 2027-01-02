import { Select } from "./Select";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Clipboard, Pencil, PinOff, RefreshCw, Trash2 } from "lucide-react";
import { useStoreRef } from "@/state/store-ref";
import { openRoomRow } from "@/lib/last-room-thread";
import type { Bot, Group } from "@/state/store";
import { groupDisplayName } from "@/lib/group-name";
import { notifyReviewSaved, observeReview } from "@/lib/review-updates";
import { api } from "@/state/api";
import { t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { useCopyFeedback } from "@/lib/copy-text";
import { usageBotNames } from "@/lib/usage-bot-names";
import { REVIEW_PATH, validReview, type ReviewPin, type ReviewNote, type WorkspaceReview } from "../../shared/workspace-review";

type Props = {
  choices: ReviewPin[];
  botNames?: ReadonlyMap<string, string>;
  local: ReviewPin[];
  folded: boolean;
  apply: (review: WorkspaceReview) => boolean;
  open: (key: string) => void;
};

type RosterProps = Omit<Props, "choices" | "open" | "botNames"> & {
  bots: readonly Bot[];
  rooms: readonly Group[];
  folders: readonly string[];
  openFolder: (name: string) => void;
  openBot: (bot: Bot) => void;
  viewerEmail: string | null | undefined;
  onNavigate: (() => void) | undefined;
};

export function RosterReviewShelf({ bots, rooms, folders, openFolder, openBot, viewerEmail, onNavigate, ...review }: RosterProps) {
  const store = useStoreRef();
  const choices = [
    ...bots.map(b => ({ key: "bot:" + b.id, label: b.name })),
    ...rooms.filter(g => !g.defaultKind).map(g => ({ key: "group:" + g.id, label: groupDisplayName(g) })),
    ...folders.map(name => ({ key: "folder:" + name, label: name })),
  ];
  function open(key: string) {
    const bot = bots.find(b => "bot:" + b.id === key);
    const room = rooms.find(g => "group:" + g.id === key);
    if (bot) openBot(bot);
    else if (room) openRoomRow(store.dispatch, room, store.state(), viewerEmail);
    else {
      const folder = folders.find(name => "folder:" + name === key);
      if (folder !== undefined) openFolder(folder);
      return;
    }
    onNavigate?.();
  }
  return <ReviewShelf {...review} choices={choices} botNames={usageBotNames(bots)} open={open} />;
}

const button = "inline-flex min-h-9 min-w-9 items-center justify-center rounded-md px-1 text-ink-secondary hover:bg-raised disabled:opacity-40";

function iconLabel(label: string) {
  return { title: label, "aria-label": label };
}

function CopyNote({ text }: { text: string }) {
  const action = useCopyFeedback(text);
  return <button type="button" className={button} onClick={action.copy}
    {...iconLabel(t(action.state === "failed" ? "common.copyFailed" : "common.copy"))}>
    {action.state === "copied" ? <Check size={16} /> : <Clipboard size={16} />}
  </button>;
}

export function ReviewShelf({ choices, botNames, local, folded, apply, open }: Props) {
  const [show, setShow] = useState(false);
  const [board, setBoard] = useState<WorkspaceReview>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<"read" | "write" | false>(false);
  const [{ draft, editing }, setEditor] = useState<{ draft: string; editing?: ReviewNote }>({ draft: "" });
  const submitted = useRef<ReviewNote | undefined>(undefined);
  const [applied, setApplied] = useState("");
  const request = useRef<AbortController | null>(null);
  const refreshPending = useRef(false);
  const ready = !busy && !failed;
  const combined = [...local, ...(board?.pins ?? []).filter(p => !local.some(item => item.key === p.key))];
  const options = choices.filter(item => !board?.pins.some(pin => pin.key === item.key));
  const displayName = (pin: ReviewPin) => pin.key.startsWith("bot:")
    ? botNames?.get(pin.key.slice(4)) ?? pin.label : pin.label;
  const label = t("sidebar.section.pinned") + " · " + t("room.kenNotes");
  const current = editing && board?.notes.find(n => n.id === editing.id);
  const stale = editing && (current?.text !== editing.text || current?.done !== editing.done);
  const scope = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? t("model.account") : t("pair.deviceLabel");

  async function sync(change?: WorkspaceReview, receipt?: ReviewNote) {
    if (request.current || (change && (change.revision !== board?.revision || !ready))) return;
    refreshPending.current = false;
    const controller = new AbortController();
    // Only reconcile inserts or text changes. A no-op edit has no unique acknowledgement.
    if (receipt) submitted.current = editing?.text === receipt.text ? undefined : receipt;
    request.current = controller;
    setBusy(change || submitted.current ? "write" : "read");
    try {
      const next = await api<unknown>(REVIEW_PATH, {
        ...(change && { method: "POST", body: JSON.stringify(change) }),
        signal: controller.signal, cache: "no-store", timeoutMs: 15000,
      });
      if (controller.signal.aborted) return;
      if (!validReview(next)) throw Error();
      setBoard(next);
      if (change) notifyReviewSaved();
      setFailed(false);
      // If the save response was lost, an authenticated refresh can confirm this exact note.
      const sent = receipt ?? submitted.current;
      submitted.current = undefined;
      if (sent) {
        const saved = next.notes.find(n => n.id === sent.id);
        if (saved) setEditor(state => {
          if (saved.text !== sent.text || saved.done !== sent.done) {
            return state.editing ? state : { ...state, editing: sent };
          }
          return state.draft === sent.text ? { draft: "" } : { ...state, editing: saved };
        });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = (error as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        setBoard(undefined);
        setEditor({ draft: "" });
        setApplied("");
        submitted.current = undefined;
      }
      setFailed(true);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
        if (refreshPending.current && !document.hidden) void sync();
      }
    }
  }
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);
  useEffect(() => {
    if (!show) return;
    const reload = () => {
      if (request.current) refreshPending.current = true;
      else void sync();
    };
    const stop = observeReview(reload);
    if (!document.hidden) reload();
    return () => { refreshPending.current = false; stop(); };
  }, [show]);

  return <section aria-label={label} data-workspace-review="" className="mb-1 min-w-0 text-[13px] text-ink">
    <button type="button" className="flex min-h-10 w-full items-center gap-1 rounded-md px-1 text-ink-secondary hover:bg-raised"
      aria-expanded={show} onClick={() => setShow(!show)}>
      {show ? <ChevronDown size={16} /> : <ChevronRight size={16} />}{label}
    </button>
    {show && <div className="rounded-lg bg-inset p-2" aria-busy={!!busy}>
      <div className="flex items-center justify-between">
        <span>{scope}</span>
        <button type="button" disabled={!!busy} className={button} onClick={() => void sync()} {...iconLabel(t("activity.refresh"))}>
          <RefreshCw size={16} className={busy ? "animate-spin" : ""} />
        </button>
      </div>
      {failed && <p role="alert">{t("botLimit.paused.saveFailed")} · {t("activity.refresh")}</p>}
      {board && <>
        <fieldset disabled={!ready} className="min-w-0">
          <button type="button" className={button} aria-expanded={!board.folded} onClick={() => void sync({ ...board, folded: !board.folded })}>
            {board.folded ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
            {t("sidebar.section.pinned")} ({board.pins.length})
          </button>
          {!board.folded && board.pins.map((pin, index) => {
            const item = choices.find(option => option.key === pin.key);
            const name = item ? displayName(item) : pin.label;
            return <div key={pin.key} className="flex items-center" data-review-pin={pin.key}>
              <button type="button" disabled={!item} className="min-h-9 min-w-0 flex-1 truncate text-start" title={name}
                onClick={() => open(pin.key)}>{name}</button>
              {[-1, 1].map(by => <button type="button" key={by} className={button} disabled={!board.pins[index + by]}
                {...iconLabel(t(by < 0 ? "team.moveUp" : "team.moveDown") + " · " + name)} onClick={() => {
                  const pins = board.pins.slice();
                  pins.splice(index, 1);
                  pins.splice(index + by, 0, pin);
                  void sync({ ...board, pins });
                }}>{by < 0 ? <ArrowUp size={16} /> : <ArrowDown size={16} />}</button>)}
              <button type="button" className={button} {...iconLabel(t("sidebar.bot.unpin") + " · " + name)}
                onClick={() => void sync({ ...board, pins: board.pins.filter(p => p.key !== pin.key) })}><PinOff size={16} /></button>
            </div>;
          })}
          {!!options.length && board.pins.length < 64 && <Select className="w-full" value=""
            aria-label={t("sidebar.bot.pin")} onChange={event => {
              const item = options.find(p => p.key === event.target.value);
              if (item) void sync({ ...board, folded: false, pins: [...board.pins, item] });
            }}>
            <option value="">+ {t("sidebar.bot.pin")}</option>
            {options.map(p => <option key={p.key} value={p.key}>{displayName(p)}</option>)}
          </Select>}
          {!!local.length && <button type="button" className={button} disabled={combined.length > 64}
            onClick={() => void sync({ ...board, pins: combined, folded })}>
            {t("sidebar.section.pinned")} ({local.length}) → {scope}
            {combined.length > 64 && <span className="ms-1 text-warning">({combined.length} / 64)</span>}
          </button>}
          {board.pins.some(p => choices.some(item => item.key === p.key)) && <button type="button" className={button}
            onClick={() => { if (apply(board)) setApplied(board.revision); }}>
            {t("sidebar.section.pinned")} → {t("pair.deviceLabel")}{applied === board.revision && <Check size={16} />}
          </button>}
        </fieldset>
        <textarea className="mt-1 w-full resize-y rounded-md bg-raised p-2" rows={3} maxLength={2048} disabled={busy === "write"}
          aria-label={t("room.kenNotes")} placeholder={t("room.kenNotes")} value={draft} onChange={e => {
            const value = e.currentTarget.value;
            setEditor(state => ({ ...state, draft: value }));
          }} />
        {stale && <p role="alert">{t("botLimit.paused.saveFailed")}</p>}
        <div className="flex items-center justify-between">
          <small>{draft.length}/2048</small>
          {editing && <button type="button" className={button} disabled={!!busy} onClick={() => {
            submitted.current = undefined;
            setEditor({ draft: "" });
          }}>{t("common.cancel")}</button>}
          <button type="button" className={button} disabled={!ready || !draft.trim() || !!stale || (!editing && board.notes.length >= 24)}
            onClick={() => {
              const sent = current ? { ...current, text: draft } : { id: randomUuid(), text: draft, done: false };
              const notes = current ? board.notes.map(n => n === current ? sent : n) : [...board.notes, sent];
              void sync({ ...board, notes }, sent);
            }}>{t("common.save")}</button>
        </div>
        {board.notes.map(note => <div key={note.id} className="border-t border-ink/10 pt-2">
          <p dir="auto" className={"select-text whitespace-pre-wrap break-words " + (note.done ? "line-through opacity-65" : "")}>{note.text}</p>
          <div className="flex flex-wrap items-center justify-between">
            <button type="button" className={button} aria-pressed={note.done} {...iconLabel(t("common.done"))} disabled={!ready || note.id === editing?.id}
              onClick={() => void sync({ ...board, notes: board.notes.map(n => n === note ? { ...n, done: !n.done } : n) })}><Check size={16} /></button>
            <CopyNote text={note.text} />
            <button type="button" disabled={!ready || !!draft || !!editing} className={button} {...iconLabel(t("burst.edit"))}
              onClick={() => setEditor({ editing: note, draft: note.text })}><Pencil size={16} /></button>
            <button type="button" disabled={!ready || note.id === editing?.id} className={button} {...iconLabel(t("common.delete"))}
              onClick={() => void sync({ ...board, notes: board.notes.filter(n => n !== note) })}><Trash2 size={16} /></button>
          </div>
        </div>)}
      </>}
    </div>}
  </section>;
}
