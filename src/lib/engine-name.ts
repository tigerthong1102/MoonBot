import { ownId } from "../../shared/place-ids";
import { en, type LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";

const DEFAULT_NAME_KEY: Readonly<Record<string, LocaleKey>> = {
  claudeApi: "engines.defaultName.claudeApi",
  openaiCompat: "engines.defaultName.openaiCompat",
};

export const CHATGPT_PLAN_NAME = en["engines.defaultName.chatgpt"];
const legacyPlanNames = new Set(["ChatGPT plan", "Kế hoạch ChatGPT", "Gói ChatGPT"]);

export function planDisplayName(id: string, name: string): string {
  return legacyPlanNames.has(name) && /^chatgpt(?:-|$)/.test(ownId(id)) ? CHATGPT_PLAN_NAME : name;
}

export function engineDisplayName(instance: { instanceId: string; displayName: string }): string {
  const key = Object.hasOwn(DEFAULT_NAME_KEY, instance.instanceId) ? DEFAULT_NAME_KEY[instance.instanceId] : undefined;
  return key && instance.displayName === en[key] ? t(key) : planDisplayName(instance.instanceId, instance.displayName);
}
