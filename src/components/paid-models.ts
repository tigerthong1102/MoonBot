import { activeLocale, isolateLtr, t } from "@/lib/i18n";
import { locales } from "@/locales";

// This order is presentation only. The verified account response defines availability.
export const autoRoute = "openrouter/auto";
export const planNames = {
  starter: "Starter", plus: "Plus", pro: "Pro", super: "Super", max: "Max", ultra: "Ultra",
} as const;
export const planEndLabel = (autoRenew?: boolean) => autoRenew === true ? "settings.plan.autoRenew"
  : autoRenew === false ? "settings.plan.noRenewal" : "settings.plan.periodEnd";

export function planRemaining(remaining: number, locale: string, style: "percent" | "left") {
  const tiny = remaining > 0 && remaining < 0.01;
  const value = tiny ? 0.01 : remaining;
  const digits = value.toLocaleString(locale, {maximumFractionDigits: 2});
  if (style === "percent") {
    // The input is already a percentage. Scaling by 1/100 before rounding can
    // move a half step (e.g. 0.175) below the midpoint in just this view.
    const percent = new Intl.NumberFormat(locale, {style: "percent"}).formatToParts(0)
      .map(part => part.type === "integer" ? digits : part.value).join("");
    return tiny ? isolateLtr("<" + percent) : percent;
  }
  const label = t("planUsage.left", {remaining: digits});
  if (!tiny) return label;
  // Keep the complete percentage together in right-to-left text, including a leading sign.
  const amount = ["%" + digits, digits + "%", digits + "٪"].find((value) => label.includes(value)) ?? digits;
  return label.replace(amount, isolateLtr("<" + amount));
}

export const popularModels = new Map([
  ["openai/gpt-6.3-astra", "GPT-6.3 Astra"],
  ["openai/gpt-6.2-sol", "GPT-6.2 Sol"],
  ["openai/gpt-6.1-terra", "GPT-6.1 Terra"],
  ["anthropic/claude-opus-5.6", "Claude Opus 5.6"],
  ["anthropic/claude-sonnet-5.6", "Claude Sonnet 5.6"],
  ["anthropic/claude-fable-5.2", "Claude Fable 5.2"],
  ["google/gemini-4-neon", "Gemini 4 Neon"],
  ["google/gemini-4-carbon", "Gemini 4 Carbon"],
  ["google/gemini-4-argon", "Gemini 4 Argon"],
  ["deepseek/deepseek-v4.1-flash-1214", "DeepSeek V4.1 Flash 1214"],
  ["qwen/qwen4-max", "Qwen 4 Max"],
  ["x-ai/grok-4.7", "Grok 4.7"],
  ["moonshotai/kimi-k3.2-flash", "Kimi K3.2 Flash"],
  ["z-ai/glm-5.4", "GLM 5.4"],
  ["minimax/minimax-m4", "MiniMax M4"],
  ["tencent/hy4.1-flash", "Tencent HY4.1 Flash"],
]);

export function rankedModels(offered: string[]) {
  const rest = new Set(offered);
  const auto = rest.delete(autoRoute);
  const top = [...popularModels.keys()].filter(id => rest.delete(id));
  return { auto, top, rest: [...rest].sort() };
}

function compact(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function modelSearchHint(models: string[], locale: string, fallback: string) {
  const available = new Set(models);
  available.delete(autoRoute);
  available.delete("");
  const count = available.size;
  if (!count) return fallback;
  const key = count === 1 ? "paidChat.searchOne" : "paidChat.searchMany";
  return locale === activeLocale() && locales[locale]?.[key] ? t(key, {count}) : fallback + " · " + count;
}

export function modelMatcher(query: string) {
  const terms = query.split(/\s+/).map(compact).filter(Boolean);
  return (id: string) => {
    if (!terms.length) return !query.trim();
    const alias = id === autoRoute ? "Smart Auto OpenRouter Auto Router" : id.startsWith("openai/gpt-") ? "ChatGPT" + id.slice("openai/gpt".length) : "";
    const haystack = compact([id, popularModels.get(id), alias].join(" "));
    return terms.every(term => haystack.includes(term));
  };
}
