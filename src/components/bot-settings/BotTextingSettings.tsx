import { pageIsThisComputer } from "@/lib/companion-bridge";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import { useStoreSelector } from "@/state/store-select";
import { BotAddressSettings } from "../BotAddressSettings";
import { BotLineSettings } from "../BotLineSettings";
import { SettingsGroup, SettingsRows } from "../SettingsPrimitives";
import type { BotPatch } from "./useBotSettingsDerived";
import { useBotEditor } from "./BotEditorContext";

export function useDesktopTexting() {
  const { draft } = useBotEditor();
  const personal = useStoreSelector(state => Boolean(state.config && !state.config.cloudHome && !state.config.team));
  return !draft && personal && pageIsThisComputer() && import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1";
}

/** Use the bot being edited, even when a different chat or a room is selected. */
export function BotTextingSettings({ bot, patch }: {
  bot: Pick<Bot, "id" | "threadId" | "name" | "hidden" | "connectorScopes" | "connectorTools" | "composio"> & { busy?: boolean };
  patch?: (change: BotPatch) => void;
}) {
  const allowed = useDesktopTexting();
  if (!allowed || bot.hidden) return null;
  return <SettingsGroup block="texting" label={t("texting.title")}>
    <SettingsRows>
      <BotLineSettings key={bot.id + ":" + bot.threadId} bot={bot} />
      <BotAddressSettings key={bot.id} bot={bot} patch={patch} />
    </SettingsRows>
  </SettingsGroup>;
}
