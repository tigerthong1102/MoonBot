import { DesktopRow } from "../BrowserDesktopRows";
import { Sparkles } from "lucide-react";

import { modelScopeLabel, t } from "@/lib/i18n";
import { currentTaskBot, type Bot } from "@/state/store";
import { EffortRow, ModelPicker } from "../ModelPicker";
import type { useBotSettingsDerived } from "../bot-settings/useBotSettingsDerived";
import { ComputerCard } from "./ComputerTab";
import { BotConversations } from "./Conversations";
import type { SimplePageId } from "./page-registry";
import { RoutinesCard } from "./Routines";
import { TryAsking } from "./TryAsking";
import { panelTabStackCls, RowIcon, rowCls, RowText } from "./rows";
import { useStoreSelector } from "@/state/store-select";
import { newChatBot } from "@/state/new-chat";

type Derived = ReturnType<typeof useBotSettingsDerived>;

/** While a blank chat is open the chat shows it, not the conversation it covers: the Model and Reasoning rows show and
 * set the blank chat's choices, which the first send applies to the conversation it makes. */
export function useShownThread(bot: Bot): Bot {
  const newChat = useStoreSelector((state) => state.newChat);
  return currentTaskBot(newChatBot(bot, newChat));
}

export function ModelRows({ bot, show }: { bot: Bot; show: "model" | "reasoning" }) {
  const thread = useShownThread(bot);
  if (show === "reasoning") return <EffortRow bot={thread} threadId={thread.threadId} className="px-1 [&>*:first-child]:mt-0" />;
  return (
    <div data-panel-row="model" className={rowCls}>
      <ModelPicker
        key={thread.threadId}
        bot={thread}
        contained
        threadId={thread.threadId}
        scopeLabel={modelScopeLabel("botPanel.thisConversation")}
        label={<div className="flex min-w-0 items-center gap-2.5"><RowIcon icon={Sparkles} /><RowText title={modelScopeLabel("botPanel.thisConversation")} /></div>}
      />
    </div>
  );
}

export function DetailsTab({ bot, derived, onOpen }: {
  bot: Bot;
  derived: Derived;
  onOpen: (page: SimplePageId) => void;
}) {
  return (
    <div data-panel-tabpanel="details" className={panelTabStackCls}>
      <BotConversations bot={bot} onOpen={onOpen} />
      {import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? <div className="divide-y divide-hairline rounded-xl border border-hairline">
        <DesktopRow anchor="routines" name={t("botSettings.simple.routines")}/>
        <DesktopRow anchor="computer" name={t("computer.screenOf",{name:bot.name})}/>
      </div> : <>
        <RoutinesCard bot={bot} routines={derived.botRoutines} onOpen={onOpen} />
        <ComputerCard bot={bot} />
      </>}
      <TryAsking bot={bot} />
    </div>
  );
}
