import { API_EFFORTS, OPENAI_REASONING } from "../../server/drivers/compat-reasoning.ts";

export function catalogEfforts(id,model,supported) {
  return supported?.get(model) ?? (id==="openrouter" ? [] : efforts(id,model));
}

// Advertise only effort values understood by the concrete model and transport.
export function efforts(id,model) {
  if (typeof model!=="string") return [];
  if (id==="openrouter") return API_EFFORTS;
  if (id==="gemini" && /^gemini-(?:2\.5-(?:pro|flash-lite)|3-flash|3\.1-flash-lite)(?:-preview(?:-\d{2}-\d{2})?)?$/.test(model)) return API_EFFORTS;
  if (id==="gemini" && ["gemini-4-neon","gemini-4-carbon","gemini-4-hydrogen","gemini-helium"].includes(model)) return API_EFFORTS;
  if (id==="grok" && ["grok-4.7","grok-4.6","grok-4.5"].includes(model)) return [...API_EFFORTS,...(model==="grok-4.7"?["xhigh"]:[])];
  if (id==="grok" && model==="grok-4.3") return ["none","low","medium"];
  if (id==="groq" && /^openai\/gpt-oss-(?:20|120)b$/.test(model)) return API_EFFORTS;
  if (id==="deepseek" && ["deepseek-flash","deepseek-v4-pro"].includes(model)) return ["low","high","max"];
  if (id==="anthropic") {
    if (/^claude-opus-4-5(?:-\d{8})?$/.test(model)) return API_EFFORTS;
    if (/^claude-(?:opus|sonnet)-4-6(?:-\d{8})?$/.test(model)) return [...API_EFFORTS,"max"];
    if (/^claude-(?:opus|sonnet)-(?:4-[789]|5(?:-\d)?)(?:-\d{8})?$/.test(model)) return [...API_EFFORTS,"xhigh","max"];
  }
  if (id!=="openai") return [];
  const family=model?.replace?.(/-\d{4}-\d\d-\d\d$/,"");
  if (/^gpt-(5\.4(-mini|-nano)?|5\.5)$/.test(family)) return ["none","low","medium","high","xhigh"];
  if (family==="gpt-6-luna") return ["none","low","medium","high","xhigh","max"];
  if (family==="gpt-6.3-astra") return ["low","medium","high","xhigh","max"];
  if (/^gpt-5(?:\.[0-9]+)?-pro$/.test(family)) return ["high"];
  return OPENAI_REASONING.test(family) ? API_EFFORTS : [];
}

// Model families where the web transport can submit a picture. Individual
// credential entitlements can still vary, so do not retry a rejected image.
export function imageInput(id,model) {
  switch(id) {
    case "openai":return /^(?:gpt-(?:4o|4\.1|[5-9])|o3|o4-mini)(?:[.-]|$)/.test(model) && !model.startsWith("o3-mini");
    case "anthropic":return model?.startsWith("claude-") ?? false;
    case "gemini":return model?.startsWith("gemini-") ?? false;
    case "grok":return /^grok-(?:[4-9]|.*vision)/.test(model);
    case "mistral":return /^(mistral-(small|medium|large)|ministral-|pixtral-)/.test(model);
    case "glm":return /\d[vV]/.test(model);
    case "kimi":return /^kimi-k(?:2\.[5-9]|[3-9])/.test(model);
    case "deepseek":return model==="deepseek-flash";
    case "minimax":return /^minimax-m(?:3(?:\.1)?|4)(?:-(?:highspeed|flash|lightning))?$/i.test(model);
    case "qwen":return /^qwen(?:[\d.]*-vl-|(?:3\.[5-8]|4)-(?:plus|flash|max|[\d.]+b))/i.test(model);
    case "groq":return /llama-4-(?:scout|maverick)/i.test(model);
    case "openrouter":return /-vl-|vision|gpt-(4o|4\.1|5|6)|claude-|gemini-|qwen3\.[56]-(?!coder)|llama-4-|grok-4|glm-[\d.]+v|kimi-k(?:2\.[5-9]|3)/i.test(model);
    default:return false;
  }
}
