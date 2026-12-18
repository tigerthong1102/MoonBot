import { SlidersHorizontal } from "lucide-react";
import { useStoreDispatch } from "@/state/store-select";
import { useState } from "react";
import { t } from "@/lib/i18n";
import type { Group } from "@/state/store";
import { KenBoardSetup } from "./KenBoardSetup";

const prefix = /^\/(?:council(?:\s+--(critique|board)(?=\s|$))?|(twin))(?=\s|$)\s?/i;

// Keep the command in the thread's draft for retries. The editor sees the question only.
export const advisoryPrefix = (text: string) => /^\/(?:council --board|twin) /i.exec(text)?.[0] ?? "";

const switchStyle = "h-4 w-7 shrink-0 cursor-pointer appearance-none rounded-full bg-current/25 p-0.5 before:block before:size-3 before:rounded-full before:bg-white before:shadow-sm checked:bg-blue-600 checked:before:translate-x-3 focus-visible:outline-2";

export function CouncilPicker({ text, edit, board, group }: { text: string; edit(value: string): void; board: boolean; group?: Group }) {
  const dispatch = useStoreDispatch();
  const [setup, setSetup] = useState<"enable" | "edit" | null>(null);
  const [menu, setMenu] = useState(false);
  const match = prefix.exec(text);
  const mode = match?.[1]?.toLowerCase();
  const twin = Boolean(match?.[2]);
  const ordinary = !!match && !twin && mode !== "board";
  const select = (command: string) => edit(command + text.replace(prefix, ""));
  const active = mode === "board";
  const state = group?.kenBoardState;
  const available = board && Boolean(state);
  const toggle = (enabled: boolean) => {
    if (!enabled) select("");
    else if (!available) select("/council ");
    else if (state !== "ready") setSetup("enable");
    else select("/council --board ");
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 text-xs text-ink-secondary">
      <label className="flex cursor-pointer items-center gap-1.5 py-1">
        AI Council
        <input type="checkbox" role="switch" checked={active || setup === "enable" || ordinary}
          aria-description={available ? t("room.kenBoard") : undefined} onChange={event => toggle(event.target.checked)} className={switchStyle} />
      </label>
      {available && <label className="flex cursor-pointer items-center gap-1.5 py-1">
        AI Twin
        <input type="checkbox" role="switch" checked={twin} aria-description={t("room.councilTwin")}
          onChange={event => select(event.target.checked ? "/twin " : "")} className={switchStyle}/>
      </label>}
      {!available && ordinary && <label><input type="checkbox" checked={mode === "critique"}
        onChange={event => select(event.target.checked ? "/council --critique " : "/council ")} /> {t("room.councilCritique")}</label>}
      {available && <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}
        onKeyDown={e => { if (e.key === "Escape" && menu) { e.stopPropagation(); setMenu(false); e.currentTarget.querySelector("button")?.focus(); } }}>
        <button type="button" className="grid size-7 place-items-center rounded-md hover:bg-current/10"
          aria-label={t("settings.title")} aria-expanded={menu} onClick={() => setMenu(!menu)}><SlidersHorizontal size={15} /></button>
        {menu && <div className="absolute bottom-full end-0 z-30 mb-1 grid min-w-32 rounded-lg border border-current/15 bg-surface p-1 text-ink shadow-lg">
          <button type="button" className="rounded-md px-3 py-2 text-start hover:bg-current/10" onClick={() => { setMenu(false); setSetup("edit"); }}>AI Council</button>
          <button type="button" className="rounded-md px-3 py-2 text-start hover:bg-current/10" onClick={() => {
            setMenu(false); dispatch({ type: "toggleAppSettings", open: true, section: "aiTwin" });
          }}>AI Twin</button>
        </div>}
      </div>}
      {setup && group && <KenBoardSetup group={group} close={enable => { setSetup(null); if (enable && setup === "enable") select("/council --board "); }} />}
    </div>
  );
}
