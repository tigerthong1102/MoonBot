import { CEO_TITLE, isDefaultCeo } from "../../shared/default-bot";
import type { Bot } from "@/state/store";

export function WebCeo({bot}: {bot?: Bot}) {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" || (bot && !isDefaultCeo(bot))) return null;
  return <span data-web-ceo="" className="shrink-0 rounded-md bg-ink/[.065] px-1.5 py-0.5 text-[10px] font-semibold leading-3 text-ink-secondary">{CEO_TITLE}</span>;
}
