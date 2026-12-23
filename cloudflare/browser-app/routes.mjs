// Advertise only effort values understood by the concrete model and transport.
export function efforts(id,model) {
  if (id!=="openai") return [];
  const family=model?.replace?.(/-\d{4}-\d\d-\d\d$/,"");
  if (/^gpt-(5\.4(-mini|-nano)?|5\.5)$/.test(family)) return ["none","low","medium","high","xhigh"];
  if (family==="gpt-6-luna") return ["none","low","medium","high","xhigh","max"];
  if (family==="gpt-6.3-astra") return ["low","medium","high","xhigh","max"];
  return [];
}

// Model families where the web transport can submit a picture. Individual
// credential entitlements can still vary, so do not retry a rejected image.
export function imageInput(id,model) {
  switch(id) {
    case "openai":return /^gpt-(4o|4\.1|[56])([.-]|$)/.test(model);
    case "anthropic":return model?.startsWith("claude-") ?? false;
    case "gemini":return model?.startsWith("gemini-") ?? false;
    case "grok":return model?.startsWith("grok-4") ?? false;
    case "mistral":return /^(mistral-(small|medium|large)|ministral-)/.test(model);
    case "glm":return /\d[vV]/.test(model);
    case "kimi":return /^kimi-k2\.[5-9]/.test(model);
    case "qwen": case "groq": case "openrouter":return /vl|vision|gpt-(4o|4\.1|5|6)|claude-|gemini-|qwen3\.5|llama-4/i.test(model);
    default:return false;
  }
}
