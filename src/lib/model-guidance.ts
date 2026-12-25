import manifest from "../../shared/model-guidance/models.json";
import reviewed from "../../shared/model-guidance/review.json";
import prices from "../../shared/model-guidance/prices.json";
import type { InstanceInfo } from "@/state/store";
import { t, intlLocale } from "./i18n";

type Provider = keyof typeof manifest;
type Topic = "fast" | "analysis" | "games" | "debug" | "fix" | "classify" | "docs" | "code" | "steps" | "economy";
type Option = InstanceInfo["models"]["options"][number];
const native: Partial<Record<string,Provider>> = {codex:"openai",claudeAgent:"anthropic",antigravityAgent:"gemini",grokAgent:"grok",deepseekAgent:"deepseek"};
const origins: Partial<Record<string,Provider>> = {"https://api.openai.com":"openai","https://api.anthropic.com":"anthropic",
  "https://generativelanguage.googleapis.com":"gemini","https://api.grok.com":"grok","https://api.x.ai":"grok",
  "https://api.deepseek.com":"deepseek","https://openrouter.ai":"openrouter"};
function verifiedRoute(instance: InstanceInfo): Provider | undefined {
  if (instance.url) {
    try {const u=new URL(instance.url); const provider=origins[u.origin];
      const canonical=provider==="openrouter" ? /^\/(?:api\/v1\/?)?$/ : provider==="gemini" ? /^\/(?:v1(?:beta)?(?:\/openai)?\/?)?$/ : /^\/(?:v1\/?)?$/;
      return !u.username && !u.password && !u.search && !u.hash && canonical.test(u.pathname) ? provider : undefined;} catch {return;}
  }
  if (instance.access === "custom") return;
  return native[instance.driverKind] ?? (instance.driverKind==="openai-compat" && instance.access==="api" && Object.hasOwn(manifest,instance.instanceId) ? instance.instanceId as Provider : undefined);
}
const byOption=new WeakMap<Option[], Map<string,Option>>();
let formatting: {locale:string; formatter:Intl.NumberFormat}|undefined;
const reviewedFrom=Date.parse(reviewed.verifiedAt), reviewedUntil=Date.parse(reviewed.validUntil);
function format(n:number) {
  const locale=intlLocale();
  if (!formatting || formatting.locale!==locale) formatting={locale,formatter:new Intl.NumberFormat(locale,{maximumSignificantDigits:6})};
  return n>0 && n<0.000001 ? "<"+formatting.formatter.format(0.000001) : formatting.formatter.format(n);
}
const number=(n:unknown): n is number => typeof n==="number" && Number.isFinite(n) && n>=0 && n<=Number.MAX_SAFE_INTEGER;

/** Display-only. The account-scoped option must already exist and be selectable. Quoted costs are not an entitlement or a bill. */
export function modelGuidance(instance: InstanceInfo | undefined, id: string): {strength?:string; rates:string[]}|undefined {
  if (!instance || instance.policy || instance.snapshot.state!=="available" || instance.snapshot.unverified || instance.modelsUnconfirmed || instance.snapshot.authenticated===false) return;
  const options=instance.models.options;
  let index=byOption.get(options);
  if (!index) {index=new Map(options.map(o=>[o.id,o])); byOption.set(options,index);}
  const option=index.get(id);
  if (!option || option.orgBlocked || option.needsCliUpdate || option.unavailableInChat) return;
  const route=verifiedRoute(instance), group=route ? manifest[route] as Record<string,string|string[]>:undefined;
  const topic=group && Object.hasOwn(group,id) ? group[id] as Topic|Topic[] : undefined;
  const strength=topic ? (Array.isArray(topic)?topic:[topic]).map(k=>t(`model.guide.${k}`)).join(" · "):undefined;
  const unknown={strength,rates:[t("model.rate.unknown")]};
  if (instance.access==="subscription" || instance.snapshot.billing==="subscription") return {strength,rates:[t("model.rate.nonApi")]};
  if (!route || instance.access!=="api" || (!instance.url && (instance.instanceId!==route || instance.codexEndpoint || instance.claudeEndpoint)) || instance.customHeaders || instance.managed || instance.trialCredit ||
      instance.snapshot.chatgptPlan || instance.snapshot.freeFallback || Reflect.get(instance,"claudeBedrock") ||
      Reflect.get(instance,"managedModels") || Reflect.get(instance,"placeholderKey")) return unknown;
  const now=Date.now(), quote=option.tokenRates;
  let row: readonly (number|string)[]|undefined, tier="", estimate="";
  // Accept entire valid pairs only. Never use a missing field as zero, a proxy as its upstream, or half of two quotes.
  if (quote && number(quote.expiresAt) && now<quote.expiresAt && number(quote.inputUsdPerMillion) && number(quote.outputUsdPerMillion)) {
    const {inputUsdPerMillion:i,outputUsdPerMillion:o,maxInputUsdPerMillion:imax,maxOutputUsdPerMillion:omax}=quote;
    if (imax===undefined && omax===undefined) row=[i,o];
    else if(number(imax)&&number(omax)&&imax>=i&&omax>=o) row=[i,o,"range",imax,omax];
    if (quote.maxContextExclusive!==undefined) {
      if (!Number.isSafeInteger(quote.maxContextExclusive) || quote.maxContextExclusive<=0) row=undefined;
      else {
        const cap=quote.maxContextExclusive===272001?"≤272k":quote.maxContextExclusive===100001?"≤100k":
          quote.maxContextExclusive===200000?"<200k":`<${format(quote.maxContextExclusive)}`;
        tier=` (${t("model.rate.input")} ${cap})`;
      }
    }
    if (quote.estimated || route==="openrouter") estimate="≈ ";
  }
  if (!row && !quote && now>=reviewedFrom && now<reviewedUntil && route!=="openrouter") {
    const table=prices[route] as Record<string,(number|string)[]>;
    row=Object.hasOwn(table,id) ? table[id]:undefined;
    tier=typeof row?.[2]==="string" && row[2]!=="range" ? ` (${t("model.rate.input")} ${row[2]})`:""; estimate="";
  }
  if (!row || !number(row[0]) || !number(row[1])) return unknown;
  const part=(i:0|1)=>format(Number(row[i]))+(row[2]==="range" && number(row[3+i]) ? "–"+format(Number(row[3+i])):"");
  return {strength,rates:[`${t("model.rate.input")}: ${estimate}${part(0)} USD/1M${tier}`,`${t("model.rate.output")}: ${estimate}${part(1)} USD/1M${tier}`]};
}

/** Earliest rate boundary while the picker stays open. Recheck on returning to the app. */
export function priceRefreshDelay(options: readonly Option[], now=Date.now()): number {
  let next=60_000;
  for (const boundary of [reviewedFrom,reviewedUntil,...options.map(option=>option.tokenRates?.expiresAt)]) {
    if (typeof boundary==="number" && boundary>now) next=Math.min(next,boundary-now);
  }
  return Math.max(1,next);
}
