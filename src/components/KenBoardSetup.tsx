import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { botQualifiers } from "./BotRole";
import { Layer } from "./Layer";
import { modelScopeLabel, t } from "@/lib/i18n";
import type { Bot, Group } from "@/state/store";
import { CircleAlert, Plus, SlidersHorizontal } from "lucide-react";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { api } from "@/state/api";

import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";

const BoardModelPicker = lazy(() => import("./ModelPicker").then(m => ({ default: m.ModelPicker })));
export function boardUsage(seats?: number) {
  return t("room.kenBoard", { count: seats ? String(2 * seats - 1) : "5–7" });
}

function sameDuties(a: Record<string, string>, b: Record<string, string> = {}) {
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, task]) => b[id] === task);
}

type Candidate = Pick<Bot, "id" | "councilRole"> & { modelSelection?: { model: string } };
const modelKey = (bot: Candidate) => bot.modelSelection?.model.trim().toLowerCase().split("/").pop();

export const boardKey = (bot: Candidate) => bot.councilRole === "Ken" ? "Ken" : modelKey(bot) || bot.councilRole;

function boardSeats(bots: Candidate[], ids: string[], selected?: string) {
  const leaders = bots.filter(bot => ids.includes(bot.id) && bot.councilRole === "Ken");
  const chair = leaders.length === 1 ? leaders[0] : leaders.find(b => b.id === selected);
  const chairModel = chair && modelKey(chair);
  const independent = (bot: Candidate) => bot.councilRole === "Ken" || !chairModel || modelKey(bot) !== chairModel;
  const roles = new Set(bots.filter(bot => ids.includes(bot.id) && independent(bot) && bot.councilRole !== "Advisor").map(b => b.councilRole).filter(Boolean));
  return { roles, independent, complete: Boolean(chair) && roles.size >= 3 };
}

export function boardRoster(bots: Candidate[], ids: string[], selected?: string) {
  const leaders = bots.filter(bot => bot.councilRole === "Ken");
  const add: string[] = [];
  if (leaders.length === 1 && !ids.includes(leaders[0]!.id)) add.push(leaders[0]!.id);
  const { roles, independent } = boardSeats(bots, [...ids, ...add], selected);
  for (const bot of bots) {
    const role = bot.councilRole;
    if (!role || role === "Ken" || role === "Advisor" || roles.has(role) || !independent(bot) || roles.size - Number(roles.has("Ken")) >= 2) continue;
    add.push(bot.id);
    roles.add(role);
  }
  return { add, complete: boardSeats(bots, [...ids, ...add], selected).complete };
}

// Suggest only two directors on first setup. Preserve the entire saved panel on reopen.
export function initialBoardSeats(bots: Candidate[], members: string[], selected?: string, saved?: string[]) {
  // Membership is authoritative. A hidden member needs an explicit removal,
  // but an adviser already removed from the room needs a fresh invitation.
  if (saved?.length) return saved.filter(id => members.includes(id));
  const ids = [...members, ...boardRoster(bots, members, selected).add];
  const { independent } = boardSeats(bots, ids, selected);
  const leaders = bots.filter(bot => ids.includes(bot.id) && bot.councilRole === "Ken");
  const advisors = new Set<string>();
  return ids.filter(id => {
    const bot = bots.find(bot => bot.id === id);
    if (!bot?.councilRole || bot.councilRole === "Advisor" || !independent(bot)) return false;
    if (bot.councilRole === "Ken") return leaders.length === 1 || id === selected;
    if (advisors.size >= 2 || advisors.has(bot.councilRole)) return false;
    advisors.add(bot.councilRole);
    return true;
  });
}

export function KenBoardSetup({ group, close }: { group: Group; close(enabled: boolean): void }) {
  const visible = useStoreSelector(s => s.bots).filter(b => !b.hidden);
  const creating = useStoreSelector(s => s.botCreationPending) === true;
  const admin = useOwnerOrAdmin();
  const [confirm, setConfirm] = useState(false);
  const [newTask, setNewTask] = useState("");
  const [editing, setEditing] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const [originalTasks] = useState(() => group.kenBoardTasks ?? {});
  const [tasks, setTasks] = useState(originalTasks);
  const initial = visible.filter(b => b.councilRole || group.kenBoardIds?.includes(b.id));
  const dispatch = useStoreDispatch();
  const [original] = useState(() => group.memberIds);
  const [originalSeats] = useState(() => group.kenBoardIds ?? []);
  const selected = group.defaultResponder?.kind === "member" ? group.defaultResponder.botId : undefined;
  const [picked, setPicked] = useState(() => initialBoardSeats(initial, original, selected, originalSeats));
  const bots = visible.filter(b => b.councilRole || picked.includes(b.id) || b.id === editing || added.includes(b.id) || originalSeats.includes(b.id));
  const qualifiers = botQualifiers(bots);
  const memberName = (bot: Bot) => [bot.name, qualifiers.get(bot.id)].filter(Boolean).join(" · ");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const live = useRef(true);
  const plus = useRef<HTMLButtonElement>(null);
  const cancel = () => {
    if (pending || creating) return;
    if (!confirm) return close(false);
    setConfirm(false);
    setNewTask("");
    setError("");
    requestAnimationFrame(() => plus.current?.focus());
  };
  useModalDialog(modal, cancel);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    const row = modal.current?.querySelector<HTMLElement>("[data-board-editor]")?.parentElement;
    if (!row || !editing) return;
    const reveal = () => row.scrollIntoView?.({ block: "nearest" });
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [editing, confirm]);
  const create = () => {
    if (!admin || pending || creating || group.kenBoardTasks === undefined) return;
    setError("");
    dispatch({ type: "newBot", councilAdvisor: true, preserveSelection: true, onError: message => { if (live.current) setError(message); },
      onCreated: bot => {
        if (!live.current) return;
        setConfirm(false);
        setTasks(old => ({ ...old, [bot.id]: newTask }));
        setNewTask("");
        setAdded(ids => [...ids, bot.id]);
        setPicked(ids => [...ids, bot.id]);
        setEditing(bot.id);
      },
    });
  };
  const members = [...new Set([...original, ...picked])];
  const { independent } = boardSeats(bots, picked, selected);
  const keys = new Set(bots.filter(b => b.councilRole && picked.includes(b.id) && independent(b)).map(boardKey));
  const enough = keys.has("Ken") && keys.size >= 3 && keys.size === picked.length;
  const duties = Object.fromEntries(bots.flatMap((b): [string, string][] => {
    const task = tasks[b.id]?.trim();
    return task && picked.includes(b.id) && b.councilRole !== "Ken" ? [[b.id, task]] : [];
  }));
  const changed = !sameDuties(originalTasks, group.kenBoardTasks) || JSON.stringify(original) !== JSON.stringify(group.memberIds) ||
    JSON.stringify(originalSeats) !== JSON.stringify(group.kenBoardIds ?? []);
  const participants = bots.filter(b => picked.includes(b.id));
  const signature = JSON.stringify(participants.map(b => [b.id, b.modelSelection?.instanceId, b.modelSelection?.model, b.councilRole]));
  const latest = useRef({ signature, changed });
  latest.current = { signature, changed };
  const save = async () => {
    if (confirm || pending || creating || !enough || changed) return;
    setPending(true);
    try {
      await new Promise<void>((ready, failed) => dispatch({ type: "settleBoard", bots: participants, ready, failed }));
      if (!live.current) return;
      if (latest.current.changed || latest.current.signature !== signature) throw new Error(t("room.members.changed"));
      const byId = new Map(participants.map(bot => [bot.id, bot.modelSelection]));
      const expectedKenBoardModels = picked.map(id => [id, byId.get(id)?.instanceId, byId.get(id)?.model]);
      const result = await api<{group: Group}>(`/api/groups/${group.id}`, {
        method: "PATCH", body: JSON.stringify({ memberIds: members, expectedMemberIds: original, kenBoardIds: picked, expectedKenBoardIds: originalSeats,
          expectedKenBoardModels, kenBoardTasks: duties, expectedKenBoardTasks: originalTasks }),
      });
      if (!live.current) return;
      if (result.group.kenBoardState !== "ready" || !sameDuties(duties, result.group.kenBoardTasks) ||
          JSON.stringify(picked) !== JSON.stringify(result.group.kenBoardIds)) setError(t("room.members.changed"));
      else close(true);
    } catch (reason) {
      if (live.current) setError(reason instanceof Error ? reason.message : t("room.members.changed"));
    } finally { if (live.current) setPending(false); }
  };
  // Model menus and the team naming prompt are sibling portal layers. A native
  // showModal() would make both inert. Keep focus and the unsaved roster here.
  return <Layer modal><div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3">
    <dialog open tabIndex={-1} ref={modal} aria-modal="true" aria-labelledby="ken-council-heading"
    className="ui-modal m-auto flex max-h-[88dvh] w-[min(420px,92vw)] flex-col overflow-auto p-0 text-ink text-[length:var(--chat-text-font-size,15px)]"
    onCancel={event => { event.preventDefault(); cancel(); }}>
    <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-4 pb-2">
    <div className="flex items-center justify-between gap-2">
      <h2 id="ken-council-heading" className="min-w-0 break-words ui-agent-name font-semibold">AI Council · <bdi>{group.name}</bdi></h2>
      {!confirm && admin && group.kenBoardTasks !== undefined && <button type="button" ref={plus} className="ui-icon-button shrink-0 touch:size-11" aria-label={t("sidebar.newBot")}
        title={t("sidebar.newBot")} disabled={pending || creating || changed} onClick={() => { setError(""); setConfirm(true); }}>
        <Plus size={18} aria-hidden/>
      </button>}
    </div>
    {confirm ? <label className="mt-3 block">
      <span className="mb-1 block font-medium">{t("mobileChat.aiPrompt")}</span>
      <input autoFocus dir="auto" type="text" className="min-w-0 w-full rounded-lg border border-ink-tertiary bg-transparent px-3 py-2 text-[length:inherit] touch:min-h-11"
        maxLength={500} disabled={creating} aria-label={t("mobileChat.aiPrompt")}
        value={newTask} onChange={event => setNewTask(event.target.value)} />
    </label> : <>
    <p className="my-2 text-[length:var(--chat-text-font-size,15px)]">{t("room.councilSetup")}</p>
    {picked.filter(id => !bots.some(b => b.id === id)).map(id =>
      <label key={id} className="flex items-center gap-2 touch:min-h-11">
        <input type="checkbox" checked disabled={pending} onChange={() => setPicked(ids => ids.filter(item => item !== id))}/>
        {t("model.simple.unavailable")}
      </label>)}
    {bots.map(bot => <div key={bot.id} className="border-t border-current/10 py-2">
      <div className="flex items-center gap-2 ui-agent-name">
      <label className="flex min-w-0 flex-1 touch:min-h-11 cursor-pointer items-center gap-3">
        <input type="checkbox" checked={picked.includes(bot.id)} disabled={pending ||
            (!picked.includes(bot.id) && (!bot.councilRole || !independent(bot) || keys.has(boardKey(bot))))}
          onChange={() => { setError(""); setPicked(ids => ids.includes(bot.id) ? ids.filter(id => id !== bot.id) : [...ids, bot.id]); }}/>
        <span dir="auto" className="min-w-0 break-words">{memberName(bot)}<small className="block text-ink-secondary">
          {bot.modelSelection?.model.trim() || t("model.effort.default")}</small></span>
      </label>
      {picked.includes(bot.id) && (!bot.councilRole || !independent(bot) ||
        participants.some(other => other.id !== bot.id && boardKey(other) === boardKey(bot))) &&
        <CircleAlert size={16} role="img" aria-label={t("server.roomCouncil.boardMissing")} />}
      <button type="button" disabled={pending} title={memberName(bot) + " · " + t("settings.title")} aria-label={memberName(bot) + " · " + t("settings.title")}
        className="ui-icon-button shrink-0 touch:size-11" aria-expanded={editing === bot.id}
        onClick={() => setEditing(id => id === bot.id ? "" : bot.id)}><SlidersHorizontal size={16} aria-hidden/></button>
      </div>
      {editing === bot.id && <div data-board-editor inert={pending} className="mt-2 min-w-0">
        <Suspense fallback={<span role="status">…</span>}>
          <BoardModelPicker bot={bot} contained scopeLabel={modelScopeLabel("model.section.default")}
            label={<span className="text-sm">{modelScopeLabel("model.section.default")}</span>}/>
        </Suspense>
        <p className="mt-1 text-xs text-ink-secondary">{t("model.section.threads")}</p>
      </div>}
      {group.kenBoardTasks !== undefined && picked.includes(bot.id) && bot.councilRole !== "Ken" &&
        <input type="text" dir="auto" value={tasks[bot.id] ?? ""} disabled={pending || changed} maxLength={500}
          className="mt-1 w-full min-w-0 rounded-lg border border-ink-tertiary bg-transparent px-3 py-2 text-[length:inherit] placeholder:text-ink-secondary placeholder:opacity-100 touch:min-h-11"
          aria-label={memberName(bot) + " · " + t("mobileChat.aiPrompt")} placeholder={t("mobileChat.aiPrompt")}
          onChange={event => { setTasks({ ...tasks, [bot.id]: event.target.value }); setError(""); }} />}
    </div>)}
    {!enough && <p className="mt-2 text-[length:var(--chat-text-font-size,15px)]">{t("server.roomCouncil.boardMissing")}</p>}
    </>}
    {(changed || error) && <p role="alert" className="mt-2 text-[length:var(--chat-text-font-size,15px)]">{changed ? t("room.members.changed") : error}</p>}
    </div>
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-current/10 bg-card px-5 py-3">
      {!confirm && enough && <p aria-live="polite" className="basis-full text-[0.875em] text-ink-secondary">{boardUsage(picked.length)}</p>}
      <button type="button" className="ui-button touch:min-h-11 touch:min-w-11" disabled={pending || creating} onClick={cancel}>{t("common.cancel")}</button>
      <button type="button" className="ui-button ui-button-primary touch:min-h-11 touch:min-w-11"
        disabled={pending || creating || changed || (confirm ? !admin || group.kenBoardTasks === undefined : !enough)}
        onClick={() => confirm ? create() : void save()}>{confirm ? t("newBot.create") : t("common.save")}</button>
    </div>
  </dialog></div></Layer>;
}
