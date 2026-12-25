import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {createTrackerPriceStore,trackerOfferKey,trackerShard,trackerBrowserRoute,TRACKER_PRODUCTION_KEY,approvedTrackerFlatRate} from "./startupbot-tracker-prices.ts";

const t=Date.parse("2026-12-25T09:00:00.000Z"),H=3600000;
const origin="https://startupbot.ai/api/v1/token-prices/";
const wanted={route:"cloudflare-workers-ai",id:"@cf/meta/llama-3.1-8b-instruct"};
const ref={route:"anthropic",id:"claude-sonnet-5-6"};
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const json=(x:unknown,headers:Record<string,string>={})=>new Response(JSON.stringify(x),{headers:{"content-type":"application/json",...headers}});
const keyPair=generateKeyPairSync("ed25519"), publicKey=keyPair.publicKey.export({format:"der",type:"spki"}).subarray(-32).toString("base64");
const sources:Record<string,string>={modelsdev:"https://models.dev/api.json?type=all",litellm:"https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",cloudflare:"https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/docs/workers-ai/platform/pricing.mdx"};
const source=(id:string,checkedAt:string)=>({url:sources[id],at:checkedAt,kind:id==="cloudflare"?"provider":"community",license:id==="cloudflare"?"CC-BY-4.0":"MIT",sha256:"a".repeat(64),httpETag:null});
const ts=(n:number)=>new Date(n).toISOString();
function floor(){let last:{revision:string;checkedAt:string}|undefined;return {async accept(candidate:{revision:string;checkedAt:string}){if(last&&candidate.revision!==last.revision&&candidate.checkedAt<=last.checkedAt)return false;last=candidate;return true;}}}
function offer(w:{route:string;id:string},reference=false,tiers=[{input:"2",output:"10"}]){
 return {offer:{...w,name:w.id,key:trackerOfferKey(w.route,w.id),channel:reference?"lab-direct":"intermediary",...(reference?{reference:{basis:"catalog-reference",source:"modelsdev",tiers}}:{quote:{basis:"provider-verified",source:"cloudflare",tiers}})},events:[]};
}
function fixture(opts:{checked?:number;fresh?:number;alter?: (m:Record<string,unknown>)=>void;entries?:Record<string,unknown>;badHead?:boolean;badManifest?:boolean;badShard?:boolean;etag?:string;notModified?:boolean;status?:number}={}){
 const checked=opts.checked??t-1000,checkedAt=ts(checked),bins:Record<number,Record<string,unknown>>={};
 for(const [k,v] of Object.entries(opts.entries??{[trackerOfferKey(wanted.route,wanted.id)]:offer(wanted),[trackerOfferKey(ref.route,ref.id)]:offer(ref,true)})){
 const n=trackerShard(k);(bins[n]??={})[k]=v;
 }
 const bodies:Record<number,string>={};
 const shards=Object.fromEntries(Array.from({length:128},(_,n)=>{
  bodies[n]=JSON.stringify(bins[n]??{});const h=sha(bodies[n]);return [String(n),{hash:h,file:"b/"+h+".json"}];
 }));
 const m:Record<string,unknown>={version:1,stateHash:"a".repeat(64),checkedAt,freshUntil:ts(opts.fresh??checked+48*H),validUntil:ts(checked+7*24*H),routes:{},shards,preview:{},sourceMeta:{cloudflare:source("cloudflare",checkedAt),modelsdev:source("modelsdev",checkedAt),litellm:source("litellm",checkedAt)},primaryLinks:{},startupbot:{},events:[]};
 opts.alter?.(m);
 const body=JSON.stringify(m),revision=sha(body),signature=sign(null,Buffer.from("StartupBot public token prices / production / v1\n"+revision),keyPair.privateKey).toString("base64");
 const head={schema:2,revision,signature:opts.badHead?"A".repeat(86)+"==":signature};
 let calls:string[]=[];
 const fetcher:typeof fetch=async(url,init)=>{
  const s=String(url);calls.push(s);
  assert.equal(init?.method,"GET");assert.equal(init?.credentials,"omit");assert.equal(init?.redirect,"error");assert.equal(init?.referrerPolicy,"no-referrer");assert.equal(init?.body,undefined);
  assert.deepEqual([...new Headers(init?.headers).keys()].sort(),new Headers(init?.headers).has("if-none-match")?["accept","if-none-match"]:["accept"]);
  assert.ok(s.startsWith(origin));assert.ok(!s.includes(wanted.id)&&!s.includes(ref.id));assert.ok(!new URL(s).search);
  if(s.endsWith("current.json")){
    if(opts.notModified&&new Headers(init?.headers).has("if-none-match"))return new Response(null,{status:304});
    return json(head,{etag:opts.etag??'"a"'});
  }
  if(s.endsWith("/manifest.json"))return new Response(opts.badManifest?body+" ":body,{headers:{"content-type":"application/json"}});
  const idx=Number(/\/shards\/(\d+)\.json$/.exec(s)?.[1]);
  return new Response(opts.badShard?bodies[idx]+" ":bodies[idx],{status:opts.status??200,headers:{"content-type":"application/json"}});
 };
 return {fetcher,calls,m,head};
}
test("release has no embedded trust key; unsigned preview and any missing key never fetched",async()=>{
 assert.equal(TRACKER_PRODUCTION_KEY,undefined);let calls=0;const store=createTrackerPriceStore({now:()=>t,fetch:async()=>{calls++;throw Error("unexpected");}});
 await store.refresh([wanted]);assert.equal(calls,0);assert.equal(store.get(wanted.route,wanted.id),undefined);
});
test("signed exact shard/provider binding; known reference only with independently-reviewed matching flat price",async()=>{
 const f=fixture();const s=createTrackerPriceStore({publicKey,highWater:floor(),fetch:f.fetcher,now:()=>t});await s.refresh([wanted,ref]);
 const q=s.get(wanted.route,wanted.id);assert.equal(q?.inputUsdPerMillion,2);assert.equal(q?.estimated,false);
 assert.equal(s.get(wanted.route,"different"),undefined);assert.equal(s.get("openai",wanted.id),undefined);
 assert.equal(s.get(ref.route,ref.id),undefined);
 const verified=approvedTrackerFlatRate(ref.route,ref.id,t)!;
 assert.equal(s.get(ref.route,ref.id,verified)?.estimated,true);
 assert.equal(s.get(ref.route,ref.id,{...verified,maxContextExclusive:100}),undefined);
 assert.equal(s.get(ref.route,ref.id,{...verified,inputUsdPerMillion:999}),undefined);
 assert.equal(s.get(ref.route,ref.id,{...verified,expiresAt:t}),undefined);
 assert.ok(f.calls.length<=10);
});
test("bad signed head, mismatched manifest/shard hashes, malformed schema, missing provider metadata, expiry, unavailable HTTP fail closed",async()=>{
 for(const o of [{badHead:true},{badManifest:true},{badShard:true},{alter:(m:Record<string,unknown>)=>{m.shards={};}},{alter:(m:Record<string,unknown>)=>{m.sourceMeta={};}},{checked:t+1},{checked:t-3*24*H},{fresh:t-1},{status:404}]){
  const f=fixture(o);const s=createTrackerPriceStore({publicKey,highWater:floor(),fetch:f.fetcher,now:()=>t});await s.refresh([wanted]);assert.equal(s.get(wanted.route,wanted.id),undefined);
 }
});
test("no automatic renewal on 304; expiry does not restore stale quote",async()=>{
 let clock=t;const f=fixture({fresh:t+H,notModified:true});const s=createTrackerPriceStore({publicKey,highWater:floor(),fetch:f.fetcher,now:()=>clock});
 await s.refresh([wanted]);assert.ok(s.get(wanted.route,wanted.id));clock+=7*H;await s.refresh([wanted]);assert.equal(s.get(wanted.route,wanted.id),undefined);
});
test("malformed offer and tier uncertainty never inferred as free or flatten",async()=>{
 const key=trackerOfferKey(wanted.route,wanted.id);
 for(const entry of [
  offer(wanted,false,[{input:"0",output:"0"}]),offer(wanted,false,[{input:"2",output:"10"},{input:"3",output:"12"}]),
  {offer:{...offer(wanted).offer,quote:{source:"modelsdev",basis:"provider-verified",tiers:[{input:"2",output:"10"}]}},events:[]},
  {offer:{...offer(wanted).offer,pricingCondition:{type:"dynamic-route"}},events:[]},
  {offer:{...offer(wanted).offer,id:"@cf/private"},events:[]}
 ]){
  const f=fixture({entries:{[key]:entry}});const s=createTrackerPriceStore({publicKey,highWater:floor(),fetch:f.fetcher,now:()=>t});await s.refresh([wanted]);assert.equal(s.get(wanted.route,wanted.id),undefined);
 }
});
test("signed tracker IDs reject C0, DEL, C1, bidi and malformed UTF-16 without rejecting neighboring valid characters",async()=>{
 // The fixture serves fixed public buckets. Put the candidate and a known-good sentinel into
 // the same requested bucket so a missing or rejected shard cannot masquerade as ID validation.
 const sentinelKey=trackerOfferKey(wanted.route,wanted.id);
 const bucket=trackerShard(sentinelKey);
 const sameBucket=(char:string)=>{
  for(let i=0;i<4096;i++){
   const id="test-"+char+"-id-"+i;
   if(trackerShard(trackerOfferKey(wanted.route,id))===bucket)return id;
  }
  throw Error("bucket fixture not found");
 };
 const rejected=[
  ...Array.from({length:32},(_,n)=>n),
  ...Array.from({length:33},(_,n)=>127+n),
  32,160,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069,0xd800,0xdfff,
 ].map(n=>({char:String.fromCharCode(n),allowed:false}));
 const accepted=["!","~",String.fromCharCode(161),String.fromCodePoint(0x1f600)].map(char=>({char,allowed:true}));
 for(const {char,allowed} of [...rejected,...accepted]){
  const model={route:wanted.route,id:sameBucket(char)};
  const key=trackerOfferKey(model.route,model.id);
  const f=fixture({entries:{[sentinelKey]:offer(wanted),[key]:offer(model)}});
  const store=createTrackerPriceStore({publicKey,highWater:floor(),fetch:f.fetcher,now:()=>t});
  await store.refresh([wanted]);
  const label=Array.from(char).map(c=>c.codePointAt(0)?.toString(16)).join("-");
  assert.equal(Boolean(store.get(wanted.route,wanted.id)),allowed,label+" sentinel");
  // Even a syntactically sound custom ID must not invent a provider-approved rate.
  assert.equal(store.get(model.route,model.id),undefined,label+" independent rate allowlist");
 }
});
test("route mapping and independent flat reference allowlist",()=>{
 assert.equal(trackerBrowserRoute("gemini"),"google");assert.equal(trackerBrowserRoute("grok"),"xai");assert.equal(trackerBrowserRoute("constructor"),undefined);
 assert.equal(approvedTrackerFlatRate("anthropic","custom-secret-id",t),undefined);
 assert.equal(approvedTrackerFlatRate("openai","gpt-6.3-astra",t),undefined);
});
test("wrong signing key fails closed; disabled store never fetches",async()=>{
 const other=generateKeyPairSync("ed25519").publicKey.export({format:"der",type:"spki"}).subarray(-32).toString("base64");
 const f=fixture();const bad=createTrackerPriceStore({publicKey:other,highWater:floor(),fetch:f.fetcher,now:()=>t});await bad.refresh([wanted]);assert.equal(bad.get(wanted.route,wanted.id),undefined);
 const disabled=createTrackerPriceStore({publicKey,highWater:floor(),disabled:true,fetch:async()=>{throw Error("unexpected");},now:()=>t});await disabled.refresh([wanted]);assert.equal(disabled.get(wanted.route,wanted.id),undefined);
});
test("superseded 410 triggers one bounded head recheck; no further retry in backoff",async()=>{
 const f=fixture({status:410});const s=createTrackerPriceStore({publicKey,highWater:floor(),fetch:f.fetcher,now:()=>t});
 await s.refresh([wanted]);await s.refresh([wanted]);await s.refresh([wanted]);
 assert.equal(f.calls.filter(u=>u.endsWith("current.json")).length,2);assert.equal(s.get(wanted.route,wanted.id),undefined);
});

test("fixed public request pattern; no prices without floor",async()=>{
 const a=fixture(),b=fixture();
 const x=createTrackerPriceStore({publicKey,highWater:floor(),fetch:a.fetcher,now:()=>t});
 const y=createTrackerPriceStore({publicKey,highWater:floor(),fetch:b.fetcher,now:()=>t});
 await x.refresh([wanted]);await y.refresh([{route:"private",id:"unknown-secret"}]);
 assert.deepEqual(a.calls,b.calls);
 const disabled=fixture();await createTrackerPriceStore({publicKey,fetch:disabled.fetcher,now:()=>t}).refresh([wanted]);assert.equal(disabled.calls.length,0);
});
test("persisted floor rejects older signed revision after store recreation",async()=>{
 const highWater=floor(),a=fixture({checked:t-1000}),b=fixture({checked:t-2000});
 const x=createTrackerPriceStore({publicKey,highWater,fetch:a.fetcher,now:()=>t});await x.refresh([wanted]);assert.ok(x.get(wanted.route,wanted.id));
 const y=createTrackerPriceStore({publicKey,highWater,fetch:b.fetcher,now:()=>t});await y.refresh([wanted]);assert.equal(y.get(wanted.route,wanted.id),undefined);
});
