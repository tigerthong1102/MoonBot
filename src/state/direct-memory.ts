import { isDefaultCeo } from "../../shared/default-bot";
import { webIntent } from "../../shared/web-intent";
import { forPrivateTurn } from "@/lib/local-memory";
import type { Action, Bot } from "./store";
import type { ConfigStatus } from "./config-status";

type Send = Extract<Action, { type: "send" }>;
type Settings = ConfigStatus & {
  webSettings?: { includeNotes?: boolean; includeProfile?: boolean };
  features?: { autoRecall?: boolean };
};

export function forDirectSend(action: Send, bot: Bot | undefined, config: Settings | null) {
  if (!bot || !config || config.team || config.cloudHome || bot.memoryEnabled === false ||
      config.features?.autoRecall === false || config.webSettings?.includeProfile === false ||
      config.webSettings?.includeNotes === false || action.apps?.length || action.mentions?.length ||
      action.dataContext || action.openPage || action.pointed?.length || action.mode === "goal" ||
      action.webImage || action.text.trimStart().startsWith("/") || webIntent(action.text.trim())) return;
  return forPrivateTurn(isDefaultCeo(bot) ? "ken" : "personal", action.text);
}
