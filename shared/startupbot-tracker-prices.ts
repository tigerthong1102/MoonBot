import type { TokenRates } from "./openrouter-catalog-price.ts";
import checked from "./model-guidance/prices.json" with {type:"json"};
import review from "./model-guidance/review.json" with {type:"json"};

const ROOT = "https://startupbot.ai/api/v1/token-prices/";
const DOMAIN = "StartupBot public token prices / production / v1\n";
const HOUR = 3600000;
const RETENTION = 7 * 24 * HOUR;
// The production public key is deliberately absent until the signed service and
// independently enrolled key are verified. Never use the unsigned dated preview.
export const TRACKER_PRODUCTION_KEY: string | undefined = undefined;
const own = (v: object, k: string) => Object.hasOwn(v,k);
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const exact = (v: unknown, required: string[], optional: string[] = []): v is Record<string,unknown> =>
  record(v) && required.every(k=>own(v,k)) && Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const sha = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const date = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
// Reject every C0/C1 control code unit, including DEL, before using an ID in signed-shard keys.
function hasControlCodeUnit(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 31 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}
const safeId = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 230 && !hasControlCodeUnit(s) &&
  !/[\s"'\\`<>\u202a-\u202e\u2066-\u2069]/u.test(s) &&
  !["__proto__","constructor","prototype"].includes(s) && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
const safeRoute = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(s) &&
  !["constructor","prototype"].includes(s);
const etag = (s: unknown): s is string => typeof s === "string" && /^(?:W\/)?"[\x21\x23-\x7e]{0,180}"$/.test(s);
const money = (s: unknown): number|undefined => {
  if (typeof s !== "string" || !/^(?:0|[1-9]\d{0,6})(?:\.\d{1,18})?$/.test(s)) return;
  const value=Number(s);return Number.isFinite(value)&&value>=0&&value<=1000000?value:undefined;
};
function b64(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)); }
function decode(s: unknown, n: number): Uint8Array|undefined {
  if (typeof s !== "string" || s.length !== 4*Math.ceil(n/3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return;
  try {const a=Uint8Array.from(atob(s),c=>c.charCodeAt(0)); if(a.length===n&&b64(a)===s)return a;}catch { /* Invalid base64. */ }
}
function part(s:string) {return b64(new TextEncoder().encode(s)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
export const trackerOfferKey = (route: string,id:string) => part(route)+"."+part(id);
export function trackerShard(key:string) {let n=2166136261;for(let i=0;i<key.length;i++) n=Math.imul(n^key.charCodeAt(i),16777619);return (n>>>0)%128;}
type Wanted = {route:string;id:string};
// This fixed public allowlist is independent of available models, user accounts,
// sessions and search. Update it only during a reviewed app release.
const PUBLIC_BUCKETS = [13,22,56,79,85,93,100,114] as const;
type Floor = {revision:string;checkedAt:string};
// Production adapters must atomically compare and durably advance the verified
// floor (same exact revision accepted, older/equal timestamp different revision denied).
export type TrackerHighWater = {accept(candidate: Readonly<Floor>): Promise<boolean>};
type Header = {schema:2;revision:string;signature:string};
type Manifest = {version:1;checkedAt:string;freshUntil:string;validUntil:string;sourceMeta:Record<string,unknown>;shards:Record<string,{file:string;hash:string}>};
type Cache = {head:Header;manifest:Manifest;etag?:string;lastFetch:number;shards:Map<number,Record<string,unknown>>;attempts:Map<number,number>};
export const trackerBrowserRoute = (route: string):string|undefined => {
  const map: Record<string,string> = {openai:"openai",anthropic:"anthropic",gemini:"google",grok:"xai",deepseek:"deepseek",mistral:"mistral",kimi:"moonshotai",qwen:"alibaba",minimax:"minimax",glm:"zai",groq:"groq",openrouter:"openrouter"};
  return own(map,route)?map[route]:undefined;
};
/** The independent provider-price review constrains reference admission; it is not supplied by the tracker. */
export function approvedTrackerFlatRate(route:string,id:string,now:number):TokenRates|undefined {
  const map:Record<string,keyof typeof checked>={openai:"openai",anthropic:"anthropic",google:"gemini",xai:"grok",deepseek:"deepseek"};
  const r=own(map,route)?map[route]:undefined;
  const end=Date.parse(review.validUntil);
  if(!r||now<Date.parse(review.verifiedAt)||now>=end||!own(checked[r],id))return;
  const row=(checked[r] as Record<string,readonly (number|string)[]>)[id];
  if(row.length!==2||typeof row[0]!=="number"||typeof row[1]!=="number"||row[0]<=0||row[1]<=0)return;
  return {inputUsdPerMillion:row[0],outputUsdPerMillion:row[1],expiresAt:end};
}
async function digest(bytes: Uint8Array<ArrayBuffer>){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");}
async function bounded(res: Response,cap:number):Promise<Uint8Array<ArrayBuffer>> {
  const len=res.headers.get("content-length");
  if(!res.body || (len!==null&&(!/^\d{1,10}$/.test(len)||Number(len)>cap))){await res.body?.cancel();throw new Error("size");}
  const reader=res.body.getReader();const out=new Uint8Array(cap);let pos=0;
  try {for(;;){const p=await reader.read();if(p.done)break;if(pos+p.value.length>cap)throw new Error("size");out.set(p.value,pos);pos+=p.value.length;}if(pos===0)throw new Error("empty");return out.slice(0,pos);}
  finally{try{await reader.cancel();}catch{/* Closed. */}}
}
function parse(b: Uint8Array):unknown {
  const text=new TextDecoder("utf-8",{fatal:true}).decode(b),value:unknown=JSON.parse(text);
  // The pinned publisher emits compact JSON.stringify bytes; this also rejects duplicate keys.
  if(JSON.stringify(value)!==text)throw new Error("noncanonical JSON");
  return value;
}
function manifest(v:unknown, now:number): Manifest|undefined {
  if (!exact(v,["version","stateHash","checkedAt","freshUntil","validUntil","routes","shards","preview","sourceMeta","primaryLinks","startupbot","events"]) ||
      v.version!==1 || !sha(v.stateHash)||!date(v.checkedAt)||!date(v.freshUntil)||!date(v.validUntil)||!record(v.sourceMeta)||!record(v.shards)) return;
  const checked=Date.parse(v.checkedAt),fresh=Date.parse(v.freshUntil),until=Date.parse(v.validUntil);
  if(checked>now||fresh<=checked||fresh>checked+48*HOUR||until!==checked+RETENTION||now>=until)return;
  const sources:Record<string,{url:string;kind:string;license:string}>={
    modelsdev:{url:"https://models.dev/api.json?type=all",kind:"community",license:"MIT"},
    litellm:{url:"https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",kind:"community",license:"MIT"},
    cloudflare:{url:"https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/docs/workers-ai/platform/pricing.mdx",kind:"provider",license:"CC-BY-4.0"}
  };
  if(Object.keys(v.sourceMeta).length!==Object.keys(sources).length)return;
  for(const [id,pin] of Object.entries(sources)){
    const s=v.sourceMeta[id];
    if(!own(v.sourceMeta,id)||!exact(s,["url","at","license","kind","sha256","httpETag"])||s.at!==v.checkedAt||!sha(s.sha256)||
      s.url!==pin.url||s.kind!==pin.kind||s.license!==pin.license||!(s.httpETag===null||etag(s.httpETag)))return;
  }
  if(Object.keys(v.shards).length!==128)return;
  for(let i=0;i<128;i++){const h=v.shards[String(i)];if(!exact(h,["hash","file"])||!sha(h.hash)||h.file!=="b/"+h.hash+".json")return;}
  return v as unknown as Manifest;
}
function validShard(v:unknown, n:number):v is Record<string,unknown>{
  if(!record(v)||Object.keys(v).length>1024)return false;
  for(const [k,entry] of Object.entries(v)){
    if(!exact(entry,["offer","events"])||!Array.isArray(entry.events)||entry.events.length>50||
      !exact(entry.offer,["route","id","name","key","channel"],["canonicalModel","quote","reference","pending","pricingCondition"])||
      !safeRoute(entry.offer.route)||!safeId(entry.offer.id)||entry.offer.key!==k||trackerOfferKey(entry.offer.route,entry.offer.id)!==k||trackerShard(k)!==n||
      typeof entry.offer.channel!=="string"||!["lab-direct","intermediary","unspecified"].includes(entry.offer.channel)||
      typeof entry.offer.name!=="string"||entry.offer.name.length<1||entry.offer.name.length>300||!entry.offer.name.trim()||
      (own(entry.offer,"canonicalModel")&&!safeId(entry.offer.canonicalModel)))return false;
  }
  return true;
}
function rate(entry:unknown, m:Manifest,wanted:Wanted,now:number):TokenRates|undefined{
  if(now>=Date.parse(m.freshUntil)||!record(entry)||!record(entry.offer))return;
  const o=entry.offer;
  if(o.route!==wanted.route||o.id!==wanted.id||o.key!==trackerOfferKey(wanted.route,wanted.id)||own(o,"pricingCondition")||own(o,"pending")||
    Number(own(o,"quote"))+Number(own(o,"reference"))!==1)return;
  const official=own(o,"quote");
  const q=official?o.quote:o.reference;
  if(!exact(q,["source","basis","tiers"])||!Array.isArray(q.tiers)||q.tiers.length!==1)return;
  const tier=q.tiers[0];if(!exact(tier,["input","output"]))return;
  if(official){
    if(q.source!=="cloudflare"||q.basis!=="provider-verified"||o.channel!=="intermediary"||o.route!=="cloudflare-workers-ai"||!(["@cf/meta/llama-3.1-8b-instruct","@cf/openai/gpt-oss-120b"].includes(wanted.id))||(own(o,"canonicalModel")&&o.canonicalModel!==wanted.id.slice(4))||!own(m.sourceMeta,"cloudflare"))return;
  }else{
    if(q.source!=="modelsdev"||o.channel!=="lab-direct"||typeof q.basis!=="string"||!["catalog-match","catalog-reference"].includes(q.basis)||
      (own(o,"canonicalModel")&&o.canonicalModel!==wanted.route+"/"+wanted.id)||!approvedTrackerFlatRate(wanted.route,wanted.id,now)||!own(m.sourceMeta,"modelsdev"))return;
    // Community reference alone cannot prove context/peak/access scope.
    // Restrict display to independently checked flat-rate IDs.
  }
  const inputUsdPerMillion=money(tier.input),outputUsdPerMillion=money(tier.output);
  if(inputUsdPerMillion===undefined||outputUsdPerMillion===undefined||inputUsdPerMillion===0||outputUsdPerMillion===0)return;
  return {inputUsdPerMillion,outputUsdPerMillion,estimated:!official,expiresAt:Date.parse(m.freshUntil)};
}
export function createTrackerPriceStore(opts:{publicKey?:string;fetch?:typeof fetch;now?:()=>number;disabled?:boolean;highWater?:TrackerHighWater}={}){
  const pin=decode(opts.publicKey,32),now=opts.now??Date.now;
  let cache:Cache|undefined,headPending:Promise<void>|undefined,attempt:number|undefined,blockedRevision:string|undefined,supersededRevision:string|undefined,lastForced:number|undefined;
  const pending=new Map<number,Promise<void>>();
  let inFlight=0,retryNotBefore=0;
  class HttpStatus extends Error { readonly status:number; constructor(status:number) {super("HTTP");this.status=status;} }
  async function get(url:string,cap:number,tag?:string) {
    const headers:Record<string,string>={accept:"application/json"};
    if(etag(tag))headers["if-none-match"]=tag;
    const res=await (opts.fetch??fetch)(url,{method:"GET",headers,credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(5000)});
    if(res.url&&res.url!==url){await res.body?.cancel();throw new Error("redirect");}
    if(res.status===304&&tag)return {tag,bytes:undefined};
    if(res.status===429){
      const raw=res.headers.get("retry-after"), seconds=raw&&/^\d{1,10}$/.test(raw)?Number(raw)*1000:raw?Date.parse(raw)-now():NaN;
      retryNotBefore=Math.max(retryNotBefore,now()+Math.min(24*HOUR,Math.max(15*60000,Number.isFinite(seconds)?seconds:0)));
    }
    if(res.status!==200||!/^application\/json(?:;|$)/i.test(res.headers.get("content-type")?.trim()??"")){await res.body?.cancel();throw new HttpStatus(res.status);}
    const t=res.headers.get("etag");return {tag:etag(t)?t:undefined,bytes:await bounded(res,cap)};
  }
  async function updateHead(){
    const old=cache,t=now(),res=await get(ROOT+"current.json",1024,old?.etag);
    if(!res.bytes){if(old)old.lastFetch=t;return;}
    const h=parse(res.bytes);
    if(!exact(h,["schema","revision","signature"])||h.schema!==2||!sha(h.revision))throw new Error("head");
    const signature=decode(h.signature,64);if(!pin||!signature)throw new Error("signature");
    const key=await crypto.subtle.importKey("raw",pin as Uint8Array<ArrayBuffer>,{name:"Ed25519"},false,["verify"]);
    if(!await crypto.subtle.verify("Ed25519",key,signature as Uint8Array<ArrayBuffer>,new TextEncoder().encode(DOMAIN+h.revision)))throw new Error("signature");
    if(old?.head.revision===h.revision){
      if(!await opts.highWater!.accept({revision:h.revision,checkedAt:old.manifest.checkedAt}))throw new Error("rollback floor");
      old.etag=res.tag;old.lastFetch=t;
      if(supersededRevision!==h.revision)blockedRevision=undefined;
      return;
    }
    const m=await get(ROOT+"revisions/"+h.revision+"/manifest.json",128*1024);
    if(!m.bytes||await digest(m.bytes)!==h.revision)throw new Error("manifest hash");
    const parsed=manifest(parse(m.bytes),now());
    if(!parsed||old&&Date.parse(parsed.checkedAt)<=Date.parse(old.manifest.checkedAt))throw new Error("invalid/older manifest");
    if(!await opts.highWater!.accept({revision:h.revision,checkedAt:parsed.checkedAt}))throw new Error("rollback floor");
    cache={head:h as Header,manifest:parsed,lastFetch:t,etag:res.tag,shards:new Map(),attempts:new Map()};blockedRevision=undefined;supersededRevision=undefined;lastForced=undefined;
  }
  function head(force=false){
    if(!pin||!opts.highWater||opts.disabled)return Promise.resolve();
    const t=now();
    if(t<retryNotBefore)return Promise.resolve();
    if(headPending)return headPending;
    if(!force&&(cache&&t-cache.lastFetch<6*HOUR||attempt!==undefined&&t-attempt<15*60000))return Promise.resolve();
    attempt=t;
    headPending=updateHead().catch(()=>{if(cache){blockedRevision=cache.head.revision;cache.etag=undefined;}}).finally(()=>{headPending=undefined;});
    return headPending;
  }
  async function shard(n:number,view:Cache){
    if(view.shards.has(n))return;
    if(pending.has(n))return pending.get(n);
    if(inFlight>=2||view.shards.size>=32||now()<retryNotBefore)return;
    const t=now(),last=view.attempts.get(n);if(last!==undefined&&t-last<15*60000)return;view.attempts.set(n,t);
    inFlight++;
    const p=(async()=>{try{
      const res=await get(ROOT+"revisions/"+view.head.revision+"/shards/"+n+".json",512*1024);
      if(!res.bytes||await digest(res.bytes)!==view.manifest.shards[String(n)].hash)return;
      const parsed=parse(res.bytes);
      if(validShard(parsed,n)&&cache===view&&view.shards.size<32)view.shards.set(n,parsed);
    }catch(e){if(e instanceof HttpStatus&&(e.status===410||e.status===503)){blockedRevision=view.head.revision;if(e.status===410)supersededRevision=view.head.revision;else {view.etag=undefined;view.lastFetch=0;}}}finally{inFlight--;pending.delete(n);}})();
    pending.set(n,p);return p;
  }
  return {
    async refresh(_legacyIgnored?:readonly Wanted[]) {
      if(!pin||!opts.highWater||opts.disabled)return;
      await head();
      const view=cache;if(!view||now()>=Date.parse(view.manifest.freshUntil))return;
      const bins=PUBLIC_BUCKETS;
      for(let i=0;i<bins.length&&blockedRevision!==view.head.revision;i+=2)await Promise.all(bins.slice(i,i+2).map(n=>shard(n,view)));
      if(blockedRevision===view.head.revision&&supersededRevision===view.head.revision&&(lastForced===undefined||now()-lastForced>=15*60000)){
        lastForced=now();
        // One head recheck on a superseded revision; never endlessly retry a stale URL.
        await head(true);
        const next=cache;
        if(next&&next!==view&&blockedRevision!==next.head.revision&&now()<Date.parse(next.manifest.freshUntil))
          for(let i=0;i<bins.length&&blockedRevision!==next.head.revision;i+=2)await Promise.all(bins.slice(i,i+2).map(n=>shard(n,next)));
      }
    },
    get(route:string,id:string,approvedFlat?:TokenRates):TokenRates|undefined {
      if(!pin||!opts.highWater||!safeRoute(route)||!safeId(id)||!cache||blockedRevision===cache.head.revision||now()>=Date.parse(cache.manifest.freshUntil))return;
      const k=trackerOfferKey(route,id),s=cache.shards.get(trackerShard(k));
      if(!s||!own(s,k))return;
      const q=rate(s[k],cache.manifest,{route,id},now());
      if(!q)return;
      const independent=approvedTrackerFlatRate(route,id,now());
      if(q.estimated&&(!independent||independent.inputUsdPerMillion!==q.inputUsdPerMillion||independent.outputUsdPerMillion!==q.outputUsdPerMillion||!approvedFlat||approvedFlat.estimated||approvedFlat.maxContextExclusive!==undefined||approvedFlat.maxInputUsdPerMillion!==undefined||
        approvedFlat.maxOutputUsdPerMillion!==undefined||approvedFlat.inputUsdPerMillion!==q.inputUsdPerMillion||approvedFlat.outputUsdPerMillion!==q.outputUsdPerMillion||
        !approvedFlat.expiresAt||approvedFlat.expiresAt<=now()))return;
      // A catalog reference may corroborate but never overwrite a first-party price.
      return q.estimated?{...q,expiresAt:Math.min(q.expiresAt!,approvedFlat!.expiresAt!,independent!.expiresAt!)}:q;
    }
  };
}
