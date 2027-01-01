import { SlidersHorizontal } from "lucide-react";
import { useStoreDispatch } from "@/state/store-select";
import { useState } from "react";
import { t } from "@/lib/i18n";
import type { Group } from "@/state/store";
import { SidebarPopoverMenu } from "./SidebarPopoverMenu";
import { Switch } from "./SettingsPrimitives";
import { boardUsage, KenBoardSetup } from "./KenBoardSetup";

const prefix = /^\/(?:council(?:\s+--(critique|board(?:-twin)?)(?=\s|$))?|(twin))(?=\s|$)\s?/i;

export function CouncilPicker({ text, edit, board, group }: { text: string; edit(value: string): void; board: boolean; group?: Group }) {
  const dispatch = useStoreDispatch();
  const [setup, setSetup] = useState<"enable" | "edit" | null>(null);
  const match = prefix.exec(text);
  const mode = match?.[1]?.toLowerCase();
  const combined = mode === "board-twin";
  const twin = combined || Boolean(match?.[2]);
  const ordinary = !!match && !twin && mode !== "board";
  const select = (command: string) => edit(command + text.replace(prefix, ""));
  const active = combined || mode === "board";
  const enableBoard = () => select(twin ? "/council --board-twin " : "/council --board ");
  const state = group?.kenBoardState;
  const available = board && Boolean(state);
  const toggle = (enabled: boolean) => {
    if (!enabled) select(twin ? "/twin " : "");
    else if (!available) select("/council ");
    else if (state !== "ready") setSetup("enable");
    else enableBoard();
  };
  return (
    <div className="relative -mx-4 flex flex-wrap items-center gap-x-3 bg-app px-4 text-xs text-ink-secondary">
      <label className="flex cursor-pointer items-center gap-1.5 py-1 touch:min-h-11">
        AI Council
        <Switch compact aria-label="AI Council" checked={active || setup === "enable" || ordinary}
          aria-description={available ? boardUsage(group?.kenBoardIds?.length) : undefined} onClick={() => toggle(!(active || setup === "enable" || ordinary))} />
      </label>
      {available && <label className="flex cursor-pointer items-center gap-1.5 py-1 touch:min-h-11">
        AI Twin
        <Switch compact aria-label="AI Twin" checked={twin} aria-description={t("room.councilTwin")}
          onClick={() => select(active ? (twin ? "/council --board " : "/council --board-twin ") : (twin ? "" : "/twin "))} />
      </label>}
      {!available && ordinary && <label className="flex cursor-pointer items-center gap-1.5 touch:min-h-11"><input type="checkbox" checked={mode === "critique"}
        onChange={event => select(event.target.checked ? "/council --critique " : "/council ")} /> {t("room.councilCritique")}</label>}
      {available && <SidebarPopoverMenu
        ariaLabel={t("settings.title")}
        width={124}
        triggerClassName="ui-icon-button touch:size-11 rounded-full bg-control"
        renderTrigger={() => <SlidersHorizontal size={16} />}
        items={[
          { key: "council", label: "AI Council", compact: true, onSelect: () => setSetup("edit") },
          { key: "twin", label: "AI Twin", compact: true,
            onSelect: () => dispatch({ type: "toggleAppSettings", open: true, section: "aiTwin" }) },
        ]}
      />}
      {active && (group?.kenBoardIds?.length ?? 0) > 4 && <span>{boardUsage(group?.kenBoardIds?.length)}</span>}
      {setup && group && <KenBoardSetup key={group.id} group={group} close={enable => { setSetup(null); if (enable && setup === "enable") enableBoard(); }} />}
    </div>
  );
}
