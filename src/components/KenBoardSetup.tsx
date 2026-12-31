import { useEffect, useRef, useState } from "react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { Layer } from "./Layer";
import { t } from "@/lib/i18n";
import type { Bot, Group } from "@/state/store";
import { SlidersHorizontal } from "lucide-react";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { api } from "@/state/api";

type Candidate = Pick<Bot, "id" | "councilRole"> & { modelSelection?: { model: string } };
const modelKey = (bot: Candidate) => bot.modelSelection?.model.trim().toLowerCase().split("/").pop();

export const boardKey = (bot: Candidate) => bot.councilRole === "Ken" ? "Ken" : modelKey(bot) || bot.councilRole;

function boardSeats(bots: Candidate[], ids: string[], selected?: string) {
  const leaders = bots.filter(bot => ids.includes(bot.id) && bot.councilRole === "Ken");
  const chair = leaders.length === 1 ? leaders[0] : leaders.find(b => b.id === selected);
  const chairModel = chair && modelKey(chair);
  const independent = (bot: Candidate) => bot.councilRole === "Ken" || !chairModel || modelKey(bot) !== chairModel;
  const roles = new Set(bots.filter(bot => ids.includes(bot.id) && independent(bot)).map(b => b.councilRole).filter(Boolean));
  return { roles, independent, complete: Boolean(chair) && roles.size >= 3 };
}

export function boardRoster(bots: Candidate[], ids: string[], selected?: string) {
  const leaders = bots.filter(bot => bot.councilRole === "Ken");
  const add: string[] = [];
  if (leaders.length === 1 && !ids.includes(leaders[0]!.id)) add.push(leaders[0]!.id);
  const { roles, independent } = boardSeats(bots, [...ids, ...add], selected);
  for (const bot of bots) {
    const role = bot.councilRole;
    if (!role || role === "Ken" || roles.has(role) || !independent(bot) || roles.size - Number(roles.has("Ken")) >= 2) continue;
    add.push(bot.id);
    roles.add(role);
  }
  return { add, complete: boardSeats(bots, [...ids, ...add], selected).complete };
}

export function KenBoardSetup({ group, close }: { group: Group; close(enabled: boolean): void }) {
  const bots = useStoreSelector(s => s.bots).filter(b => !b.hidden && b.councilRole);
  const dispatch = useStoreDispatch();
  const [original] = useState(() => group.memberIds);
  const [originalSeats] = useState(() => group.kenBoardIds ?? []);
  const selected = group.defaultResponder?.kind === "member" ? group.defaultResponder.botId : undefined;
  const [picked, setPicked] = useState(() => {
    if (originalSeats.length) return originalSeats.filter(id => original.includes(id) && bots.some(bot => bot.id === id));
    const suggested = boardRoster(bots, original, selected).add;
    const ids = [...original, ...suggested];
    const { independent } = boardSeats(bots, ids, selected);
    const chosen = new Set<string>();
    const leaders = bots.filter(bot => ids.includes(bot.id) && bot.councilRole === "Ken");
    return ids.filter(id => {
      const bot = bots.find(bot => bot.id === id);
      if (!bot?.councilRole || chosen.has(bot.councilRole) || !independent(bot)) return false;
      if (bot.councilRole === "Ken" && leaders.length > 1 && id !== selected) return false;
      chosen.add(bot.councilRole);
      return true;
    });
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const live = useRef(true);
  useModalDialog(modal, () => { if (!pending) close(false); });
  useEffect(() => {
    live.current = true;
    const dialog = modal.current!;
    dialog.showModal();
    return () => { live.current = false; dialog.close(); };
  }, []);
  const members = [...new Set([...original, ...picked])];
  const { independent } = boardSeats(bots, picked, selected);
  const keys = new Set(bots.filter(b => picked.includes(b.id) && independent(b)).map(boardKey));
  const enough = keys.has("Ken") && keys.size >= 3 && keys.size <= 4 && keys.size === picked.length;
  const changed = JSON.stringify(original) !== JSON.stringify(group.memberIds) ||
    JSON.stringify(originalSeats) !== JSON.stringify(group.kenBoardIds ?? []);
  const save = async () => {
    if (pending || !enough || changed) return;
    setPending(true);
    try {
      const result = await api<{group: Group}>(`/api/groups/${group.id}`, {
        method: "PATCH", body: JSON.stringify({ memberIds: members, expectedMemberIds: original, kenBoardIds: picked, expectedKenBoardIds: originalSeats }),
      });
      if (!live.current) return;
      if (result.group.kenBoardState !== "ready") setError(t("server.roomCouncil.boardMissing"));
      else close(true);
    } catch (reason) {
      if (live.current) setError(reason instanceof Error ? reason.message : t("room.members.changed"));
    } finally { if (live.current) setPending(false); }
  };
  return <Layer modal><dialog ref={modal} aria-modal="true" aria-labelledby="ken-council-heading"
    className="ui-modal m-auto max-h-[88dvh] w-[min(420px,92vw)] overflow-auto p-5 text-ink"
    onCancel={event => { event.preventDefault(); if (!pending) close(false); }}>
    <h2 id="ken-council-heading" className="min-w-0 break-words ui-agent-name font-semibold">AI Council · <bdi>{group.name}</bdi></h2>
    <p className="my-2 text-[length:var(--chat-text-font-size,15px)]">{t("room.councilSetup")}</p>
    <p className="mb-3 text-xs text-ink-secondary">{t("room.kenBoard")}</p>
    {bots.map(bot => <div key={bot.id} className="flex items-center gap-2 py-1 ui-agent-name">
      <label className="flex min-w-0 flex-1 touch:min-h-11 cursor-pointer items-center gap-3">
        <input type="checkbox" checked={picked.includes(bot.id)} disabled={pending ||
            (!picked.includes(bot.id) && (picked.length >= 4 || !independent(bot) || keys.has(boardKey(bot))))}
          onChange={() => { setError(""); setPicked(ids => ids.includes(bot.id) ? ids.filter(id => id !== bot.id) : [...ids, bot.id]); }}/>
        <span dir="auto" className="min-w-0 break-words">{bot.name}<small className="block text-ink-secondary">
          {[bot.councilRole, bot.modelSelection?.model].filter(Boolean).join(" · ")}</small></span>
      </label>
      <button type="button" disabled={pending} title={bot.name + " · " + t("settings.title")} aria-label={bot.name + " · " + t("settings.title")}
        className="ui-icon-button shrink-0 touch:size-11" onClick={() => {
          close(false); dispatch({ type: "toggleSettings", open: true, section: "model", botId: bot.id });
        }}><SlidersHorizontal size={16} aria-hidden/></button>
    </div>)}
    {!enough && <p className="mt-2 text-[length:var(--chat-text-font-size,15px)]">{t("server.roomCouncil.boardMissing")}</p>}
    {(changed || error) && <p role="alert" className="mt-2 text-[length:var(--chat-text-font-size,15px)]">{changed ? t("room.members.changed") : error}</p>}
    <div className="mt-5 flex flex-wrap justify-end gap-2 text-[length:var(--chat-text-font-size,15px)]">
      <button type="button" className="ui-button touch:min-h-11 touch:min-w-11" disabled={pending} onClick={() => close(false)}>{t("common.cancel")}</button>
      <button type="button" className="ui-button ui-button-primary touch:min-h-11 touch:min-w-11"
        disabled={pending || changed || !enough} onClick={() => void save()}>{t("common.save")}</button>
    </div>
  </dialog></Layer>;
}
