export interface TokenRates {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  expiresAt?: number;
  maxContextExclusive?: number;
  estimated?: boolean;
  maxInputUsdPerMillion?: number;
  maxOutputUsdPerMillion?: number;
}

/** OpenRouter catalog prompt and completion rates are USD per token; -1 denotes variable pricing. */
export function openRouterTokenRates(pricing: unknown): TokenRates | undefined {
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) return;
  const raw = pricing as Record<string, unknown>;
  const price = (value: unknown) => {
    if (typeof value !== "number" && !(typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) && value.length < 64)) return;
    const numeric=Number(value);
    // Floating-point underflow cannot turn a positive decimal rate into a free tier.
    if (Object.is(numeric,-0)) return;
    if (numeric===0 && typeof value==="string" && /[1-9]/.test(value.split(/[eE]/,1)[0])) return;
    const n = numeric * 1_000_000;
    return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : undefined;
  };
  const inputUsdPerMillion=price(raw.prompt), outputUsdPerMillion=price(raw.completion);
  if (inputUsdPerMillion === undefined || outputUsdPerMillion === undefined) return;
  if ((inputUsdPerMillion===0 || outputUsdPerMillion===0) && raw.request!==undefined && price(raw.request)!==0) return;
  return {inputUsdPerMillion,outputUsdPerMillion,estimated:true};
}

/** The authenticated Grok language catalog uses US cents per 100M tokens. A positive threshold means the base
 * rate only covers shorter contexts; zero is a sentinel for no threshold, not a promised zero long-context price. */
export function grokTokenRates(item: Record<string,unknown>): TokenRates | undefined {
  const money=(value: unknown) => typeof value==="number" && Number.isSafeInteger(value) && value>=0 && !Object.is(value,-0) ? value / 10_000 : undefined;
  const inputUsdPerMillion=money(item.prompt_text_token_price), outputUsdPerMillion=money(item.completion_text_token_price);
  if (inputUsdPerMillion === undefined || outputUsdPerMillion === undefined) return;
  const limit=item.long_context_threshold;
  if (limit !== undefined && (typeof limit!=="number" || !Number.isSafeInteger(limit) || limit<0)) return;
  return {inputUsdPerMillion,outputUsdPerMillion,...(typeof limit==="number" && limit>0 && {maxContextExclusive:limit})};
}

/** A catalog estimate can only be attached to a standard, unforced OpenRouter API route. */
export function isStandardOpenRouterQuoteRoute(config: { url: string; local?: boolean; provider?: string; customHeaders?: unknown; managedModels?: unknown }): boolean {
  if (config.local || config.provider || config.customHeaders || config.managedModels) return false;
  try {
    const url = new URL(config.url);
    return url.origin === "https://openrouter.ai" && ["/api/v1", "/api/v1/"].includes(url.pathname) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
