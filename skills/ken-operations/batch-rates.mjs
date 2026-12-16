const qwenIntl = ["qwen3.8-max", "qwen-max", "qwen3.7-plus", "qwen-plus", "qwen-flash"];
const qwenBeijing = [...qwenIntl, "qwen4-max", "qwen3.7-max", "qwen-max-latest", "qwen3.6-plus", "qwen3.5-plus",
  "qwen-plus-latest", "qwen3.8-flash", "qwen3.7-flash", "qwen3.6-flash", "qwen3.5-flash"];
const grok = ["grok-4.7", "grok-4.6", "grok-4.5", "grok-4.3", "grok-4.20-multi-agent-0309",
  "grok-4.20-0309-reasoning", "grok-4.20-0309-non-reasoning"];

export const providers = ["openai", "anthropic", "gemini", "qwen-sg", "qwen-cn", "grok", "deepseek"];
export function batchDiscount({ provider, model }) {
  if (provider === "grok") return grok.includes(model) ? 20 : 0;
  if (provider === "qwen-sg") return qwenIntl.includes(model) ? 50 : 0;
  if (provider === "qwen-cn") return qwenBeijing.includes(model) ? 50 : 0;
  return ["openai", "anthropic", "gemini"].includes(provider) ? 50 : 0;
}

export function deepSeekWindow(model, now, cutoff, reviewHours) {
  if (!["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-pro"].includes(model))
    return { state:"not_submitted", reason:"discount_unknown" };
  const at = new Date(now);
  const weekday = at.getUTCDay() > 0 && at.getUTCDay() < 6;
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
  const peak = weekday && [[60,240],[360,600]].find(([start,end]) => minute >= start - 5 && minute < end);
  if (peak) at.setUTCHours(peak[1]/60, 0, 0, 0);
  if (at.getTime() + reviewHours * 3600000 > cutoff)
    return { state:"not_submitted", reason:"insufficient_time" };
  return { state: peak ? "schedule_off_peak" : "off_peak_now", at: at.toISOString(), submitted:false,
    note:"Direct DeepSeek off-peak rates can save 50% against peak pricing. Verify rates and Chinese holidays. No Batch or booking made. Use the existing approved bot." };
}

const background = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"];

export function backgroundApproved(config) {
  return config.provider === "openai" && config.storedBackground === true && background.includes(config.model);
}

export function deliveryOption(config, hours) {
  const discount = batchDiscount(config);
  if (!discount) return;
  if (hours >= 24) return { route: "batch", windowHours: 24, standardTokenDiscountPercent: discount, maxInputs: 8 };
  if (!backgroundApproved(config)) return;
  if (hours >= 8) return { route: "background", windowHours: 8, standardTokenDiscountPercent: 40, maxInputs: 1 };
  if (hours >= 2) return { route: "background", windowHours: 2, standardTokenDiscountPercent: 30, maxInputs: 1 };
}
