import { useId, useState } from "react";
import { t } from "@/lib/i18n";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { openBotSettings } from "../../bot-panel/panel-link";
import { SettingsFoldRow, SettingsGroup, SettingsLinkRow, SettingsRows } from "../../SettingsPrimitives";

/** Account search can take us here from any chat. Only the chosen bot's panel loads its messaging data. */
export function TextingBotLinks() {
  const dispatch = useStoreDispatch();
  const bots = useStoreSelector(state => state.bots).filter(bot => !bot.hidden);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!bots.length) return null;
  const links = bots.map(bot => <SettingsLinkRow key={bot.id} title={bot.name} external
    onClick={() => openBotSettings(dispatch, "access", { botId: bot.id, page: "apps" })} />);
  return <SettingsGroup block="texting" label={t("texting.title")}>
    <SettingsRows>
      {bots.length === 1 ? links : <SettingsFoldRow id="texting-bots" title={t("botPanel.page.settings")}
        panelId={panelId} open={open} onToggle={() => setOpen(!open)}>
        {open && <div id={panelId} className="max-h-60 overflow-y-auto">{links}</div>}
      </SettingsFoldRow>}
    </SettingsRows>
  </SettingsGroup>;
}
