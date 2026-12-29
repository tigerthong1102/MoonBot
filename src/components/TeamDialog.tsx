// Modified for StartupBot.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus, X } from "lucide-react";
import { api, type Bot } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { BotPickerList } from "./BotPickerList";
import { t } from "@/lib/i18n";
import { imeComposing } from "@/lib/send-key";
import { usePersonalBotControls } from "@/lib/personal-bot-controls";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";

const MAX_SECTION_BOT_IDS = 100;

function memberChanges(initial: Set<string>, selected: Set<string>) {
  const addBotIds = [...selected].filter(id => !initial.has(id));
  const removeBotIds = [...initial].filter(id => !selected.has(id));
  const isToggleDisabled = (id: string) => {
    const member = initial.has(id);
    return member === selected.has(id) && (member ? removeBotIds : addBotIds).length >= MAX_SECTION_BOT_IDS;
  };
  return { addBotIds, removeBotIds, isToggleDisabled, tooMany: Math.max(addBotIds.length, removeBotIds.length) > MAX_SECTION_BOT_IDS };
}

export function TeamDialog({ section, rename = false, onClose, onRenamed }: {
  section?: string;
  rename?: boolean;
  onRenamed?: (oldName: string, newName: string) => void;
  onClose: () => void;
}) {
  const state = useStoreSelector((s) => ({ bots: s.bots, groups: s.groups, sections: s.sections, botCreationPending: s.botCreationPending }), sameFields);
  const dispatch = useStoreDispatch();
  const [name, setName] = useState(section ?? "");
  const managing = Boolean(section) && !rename;
  const initialMembers = useRef(new Set(managing ? state.bots.filter(bot => !bot.hidden && (bot.section?.trim() ?? "") === section).map(bot => bot.id) : []));
  const [selection, setPicked] = useState<Set<string>>(() => new Set(initialMembers.current));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (dialog.current?.querySelector<HTMLElement>("input") ?? dialog.current?.querySelector<HTMLElement>("button"))?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  const moving = section !== undefined && !rename;
  const title = rename ? t("team.rename") : managing ? t(initialMembers.current.size ? "team.manageBots" : "team.addBots") : moving ? t("team.moveTo", { name: section || t("team.noDepartment") }) : t("team.create");
  // A Lead, who is no admin, moves only the bots they can edit, by the route that checks it (/api/sidebar-sections/bots).
  const personal = usePersonalBotControls();
  const lead = useOwnerOrAdmin() === false && !personal;
  const candidates = state.bots.filter((bot) => !bot.hidden && !bot.defaultBot?.person && (managing || !moving || (bot.section?.trim() ?? "") !== section) && (!lead || !managing || bot.yourAccess === "edit"));
  const eligible = new Set(candidates.map(bot => bot.id));
  const available = (ids: Set<string>) => new Set([...ids].filter(id => eligible.has(id)));
  const picked = available(selection);
  const initial = available(initialMembers.current);
  const { addBotIds, removeBotIds, tooMany, isToggleDisabled } = memberChanges(initial, picked);
  const unchanged = managing ? !addBotIds.length && !removeBotIds.length : moving && !picked.size;
  /** Saves the dialog's changes and closes it; `then` runs once they are saved. */
  const save = async (then?: () => void) => {
    if (saving || (!moving && !name.trim()) || unchanged || tooMany) return;
    if (section === undefined && [...(state.sections ?? []), ...state.bots.map((bot) => bot.section), ...state.groups.map((group) => group.section)].includes(name.trim())) {
      setError(t("team.duplicate"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const body = rename
        ? { name: name.trim() }
        : managing
          ? { addBotIds, removeBotIds }
          : { name: name.trim(), botIds: [...picked] };
      const result: { sections: string[]; bots?: Bot[] } = await api(
        rename ? `/api/sidebar-sections?section=${encodeURIComponent(section!)}` : managing ? `/api/sidebar-sections${lead ? "/bots" : ""}?section=${encodeURIComponent(section!)}` : "/api/sidebar-sections",
        { method: rename ? "PATCH" : managing ? "PUT" : "POST", body: JSON.stringify(body) },
      );
      dispatch({ type: "sections", sections: result.sections });
      for (const bot of result.bots ?? []) dispatch({ type: "botPatched", bot });
      if (rename && section !== undefined) onRenamed?.(section, name.trim());
      onCloseRef.current();
      then?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  };
  const createBot = () => {
    const newBot = () => dispatch({ type: "newBot", section });
    if (!unchanged) { void save(newBot); return; }
    onCloseRef.current();
    newBot();
  };
  return createPortal(
    <div className="ui-scrim fixed inset-0 z-50 flex items-center justify-center p-4" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !saving) onClose();
    }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="team-dialog-title"
        className="ui-modal max-h-[90vh] w-full max-w-[430px] overflow-y-auto p-5 text-ink"
        onKeyDown={(event) => {
          if (imeComposing(event.nativeEvent)) { event.stopPropagation(); return; }
          if (event.key === "Escape" && !saving) { event.stopPropagation(); onClose(); }
          if (event.key === "Tab") {
            const controls = dialog.current?.querySelectorAll<HTMLElement>("input:enabled, button:enabled");
            if (!controls?.length) return;
            const first = controls[0], last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
          }
        }}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="team-dialog-title" className="text-[17px] font-semibold">{title}</h2>
          <button aria-label={t("team.closeDialog")} disabled={saving} onClick={onClose} className="rounded-lg p-1.5 text-ink-secondary hover:bg-raised"><X size={18} /></button>
        </div>
        {(!moving || rename) && <label className="mb-3 block text-[13px] text-ink-secondary">{t("team.name")}
          <input value={name} maxLength={60} disabled={saving} onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !imeComposing(event.nativeEvent)) void save(); }}
            className="mt-1 w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 text-[14px] text-ink" />
        </label>}
        {!rename && <>
          <p className="mb-3 text-[13px] leading-relaxed text-ink-secondary">
            {managing ? t("team.manageIntroNoDepartment") : moving ? t("team.moveIntro") : t("team.createIntro")}
          </p>
          {managing && <button disabled={saving || state.botCreationPending} onClick={createBot}
            className="mb-3 flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] text-accent hover:bg-raised disabled:opacity-40">
            <Plus size={14} />{t("sidebar.newBot")}
          </button>}
          <fieldset disabled={saving}>
            <legend className="mb-1 text-[12px] font-medium text-ink-secondary">
              {t("team.existingBots")}
              {candidates.length > MAX_SECTION_BOT_IDS && <span role="status" className="ms-2 tabular-nums" dir="ltr">
                +{addBotIds.length}/{MAX_SECTION_BOT_IDS}{managing && ` · −${removeBotIds.length}/${MAX_SECTION_BOT_IDS}`}
              </span>}
            </legend>
            <BotPickerList bots={candidates} allBots={state.bots} picked={picked} isToggleDisabled={isToggleDisabled} emptyHint={t("team.noBots")} onToggle={(id) => setPicked((previous) => {
              if (!eligible.has(id) || memberChanges(initial, available(previous)).isToggleDisabled(id)) return previous;
              const next = new Set(previous);
              if (next.has(id)) next.delete(id); else next.add(id);
              return next;
            })} />
          </fieldset>
        </>}
        {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button disabled={saving} onClick={onClose} className="ui-button ui-button-md rounded-full px-4">{t("common.cancel")}</button>
          <button disabled={saving || (!moving && !name.trim()) || unchanged || tooMany} onClick={() => void save()}
            className="ui-button ui-button-md ui-button-primary rounded-full px-4">
            {saving ? t("team.saving") : rename ? t("folder.saveName") : managing ? t("common.save") : moving ? picked.size ? t(picked.size === 1 ? "team.moveOne" : "team.moveMany", { count: picked.size }) : t("team.moveSelected") : t("team.create")}
          </button>
        </div>
      </div>
    </div>, document.body,
  );
}
