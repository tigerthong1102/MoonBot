import { isDefaultCeo } from "../../shared/default-bot";
import { webIntent } from "../../shared/web-intent";
import { currentReferences, memoryOwner, privateTurnOwner, referencesStillSaved } from "@/lib/local-memory";
import type { MemoryExcerpt } from "../../shared/account-memory";
import type { Action, Bot } from "./store";
import type { ConfigStatus } from "./config-status";

type Send = Extract<Action, { type: "send" }>;
type Settings = Pick<ConfigStatus, "team" | "cloudHome" | "features"> & {
  webSettings?: { includeNotes?: boolean; includeProfile?: boolean };
  features?: { autoRecall?: boolean };
};

function audience(action: Send, bot: Bot | undefined, config: Settings | null) {
  if (!bot || !config || config.team || config.cloudHome || bot.memoryEnabled === false ||
      config.features?.autoRecall === false || config.webSettings?.includeProfile === false ||
      config.webSettings?.includeNotes === false || action.apps?.length || action.mentions?.length ||
      action.dataContext || action.openPage || action.pointed?.length || action.mode === "goal" ||
      action.webImage || action.text.trimStart().startsWith("/") || webIntent(action.text.trim())) return;
  return isDefaultCeo(bot) ? "ken" : "personal";
}

export function forDirectSend(action: Send, bot: Bot | undefined, current: () => {config: Settings | null; bots: Bot[]}) {
  const scope = audience(action, bot, current().config);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const close = scope && window.ogb?.personalAccount?.onChange?.(cancel);
  const initial = scope && privateTurnOwner(cancel);
  let original: string | undefined;
  let disabled = !scope;
  const allowed = () => scope === audience(action, current().bots.find(item => item.id === action.botId), current().config);
  return {
    close,
    async post<T>(send: (references: MemoryExcerpt[] | undefined, signal: AbortSignal) => Promise<T>) {
      const owner = await initial;
      const { signal } = controller;
      signal.throwIfAborted();
      let sources: MemoryExcerpt[] | undefined;
      if (owner && scope) {
        const found = !disabled && allowed() ? await currentReferences(owner, scope, action.text).catch(() => []) : [];
        const active = await memoryOwner(cancel).catch(() => undefined);
        if (active !== owner) cancel();
        signal.throwIfAborted();
        // A network retry may lose sources but must never pick up new or edited ones.
        const content = JSON.stringify(found);
        original ??= content;
        if (found.length && original === content && await referencesStillSaved(owner,found).catch(()=>false) && allowed()) sources = found;
        signal.throwIfAborted();
      }
      if (!sources) disabled = true;
      return send(sources, signal);
    },
  };
}
