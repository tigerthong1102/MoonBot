// Browser chat, not an account statement. A key can also be charged elsewhere.
// Standard US rates per million [uncached input, cached input, output].
// https://developers.openai.com/api/docs/pricing/ and individual model pages.
// Do not reprice past requests when a price changes.
const rates=new Map(Object.entries({
  "gpt-6.3-astra":[8,.4,40],"gpt-6.2-sol":[2,.1,10],"gpt-6.1-terra":[1,.05,5],"gpt-6-luna":[.10,.01,.50],
  "gpt-5.5":[5,.50,30],"gpt-5.4":[2.50,.25,15],"gpt-5.4-mini":[.75,.075,4.50],"gpt-5.4-nano":[.20,.02,1.25],
  "gpt-5.2":[1.75,.175,14],"gpt-5.1":[1.25,.125,10],"gpt-5":[1.25,.125,10],
  "gpt-5-mini":[.25,.025,2],"gpt-5-nano":[.05,.005,.40],
}));
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<1e10;
const base=s=>typeof s==="string"?s.replace(/-\d{4}-\d{2}-\d{2}$/,""):"";
export function estimate(model,result){
  const u=result.usage;
  const name=base(result.model ?? model);
  const price=rates.get(name);
  if (!price || !count(u?.input_tokens)||!count(u.output_tokens)||
      ![undefined,null,"default","auto","standard"].includes(result.service_tier))return null;
  const cached=u.input_tokens_details?.cached_tokens??0;
  if(!count(cached)||cached>u.input_tokens)return null;
  const long=u.input_tokens>272000;
  if(long&&!/^(gpt-6|gpt-5\.[45]$)/.test(name))return null;
  let searches=0;
  for (const item of result.output??[]) {
    if(item.type!=="web_search_call")continue;
    if(item.status!=="completed")return null;
    if(item.action?.type==="search")searches++;
    else if(!["find","find_in_page","open_page"].includes(item.action?.type))return null;
  }
  const input=(u.input_tokens-cached)*price[0]+cached*price[1];
  return (input*(long?2:1)+u.output_tokens*price[2]*(long?1.5:1))/1e6+searches*.01;
}
// Rate windows are observations from this exact model response. Never treat
// a replenishing limit as prepaid credit or infer a reset from the wall clock.
export function windows(id,headers,at) {
  const out=[];
  for(const unit of ["requests","tokens","input-tokens","output-tokens"]) {
    const get=k=>headers.get(id==="anthropic"?"anthropic-ratelimit-"+unit+"-"+k:"x-ratelimit-"+k+"-"+unit);
    const cap=get("limit"),left=get("remaining"),reset=get("reset");
    if(!/^\d{1,13}$/.test(cap)||!/^\d{1,13}$/.test(left)||!Number(cap)||Number(left)>Number(cap))continue;
    let until=null;
    if(id==="anthropic"&&reset)until=Date.parse(reset);
    else if(reset&&reset.length<=50&&/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/.test(reset)){
      until=at;
      for(const [,n,kind] of reset.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/g))
        until+=Number(n)*({ms:1,s:1000,m:60000,h:3600000,d:86400000})[kind];
    }
    // OpenAI may return a remaining count together with an immediate reset (0s).
    // An expired window must not become an undated reading on the client.
    if (Number.isFinite(until) && Math.floor(until) <= at) continue;
    out.push({unit,cap:Number(cap),left:Number(left),until:until>at&&until<=at+31*86400000?Math.floor(until):null});
  }
  return out;
}
function empty(){return {calls:0,measured:0,input:0,output:0,cached:0,reasoning:0,searches:0,priced:0,nanos:0};}
export function capture(id,model,result,headers) {
  const u=result.usage??{};
  const input=u.input_tokens??u.prompt_tokens,output=u.output_tokens??u.completion_tokens;
  const cached=u.input_tokens_details?.cached_tokens??u.prompt_tokens_details?.cached_tokens??u.prompt_cache_hit_tokens??u.cache_read_input_tokens;
  const thinking=u.output_tokens_details?.reasoning_tokens??u.completion_tokens_details?.reasoning_tokens;
  const delta=empty();
  delta.calls=1;
  if(count(input)&&count(output)){
    delta.measured=1;
    delta.input=input+(id==="anthropic"?[u.cache_creation_input_tokens,u.cache_read_input_tokens].filter(count).reduce((a,b)=>a+b,0):0);
    delta.output=output;
    if(count(cached)&&cached<=delta.input)delta.cached=cached;
    if(count(thinking)&&thinking<=output)delta.reasoning=thinking;
  }
  if(id==="openai")delta.searches=result.output?.filter(item=>item.type==="web_search_call"&&item.action?.type==="search"&&item.status==="completed").length??0;
  // https://docs.x.ai/developers/cost-tracking — one dollar is 10^10 ticks.
  const ticks=u.cost_in_usd_ticks;
  const usd=id==="openai"?estimate(model,result):id==="openrouter"?u.cost:
    id==="grok" && Number.isSafeInteger(ticks)?ticks/1e10:null;
  if(Number.isFinite(usd)&&usd>=0&&usd<10000){delta.priced=1;delta.nanos=Math.round(usd*1e9);}
  const at=Date.now();
  return {model,delta,at,limits:windows(id,headers,at)};
}
// sql is synchronous. One short atomic operation per completed response, even
// if several replies arrive concurrently. No prompts, headers or API keys.
export function ledger(sql,scope,entry){
  sql("CREATE TABLE IF NOT EXISTS chat_meter (scope TEXT PRIMARY KEY, touched INTEGER NOT NULL, stats TEXT NOT NULL)");
  const now=Date.now();
  const cutoff=now-30*86400000;
  const row=sql("SELECT stats FROM chat_meter WHERE scope=? AND touched>=?",scope,cutoff)[0];
  const stats=row?JSON.parse(row.stats):{id:crypto.randomUUID(),since:now,all:empty(),models:[]};
  if(entry){
    let m=stats.models.find(x=>x.model===entry.model);
    if(!m){m={model:entry.model,...empty()}; stats.models.push(m);}
    m.at=entry.at;
    m.limits=entry.limits;
    for(const k of Object.keys(empty())){
      m[k]+=entry.delta[k];
      stats.all[k]+=entry.delta[k];
    }
    stats.models.sort((a,b)=>b.at-a.at);
    stats.models.length=Math.min(stats.models.length,100);
  }
  if(entry||!row){
    if(!row)sql("DELETE FROM chat_meter WHERE touched<?",cutoff);
    sql("INSERT OR REPLACE INTO chat_meter VALUES (?,?,?)",scope,now,JSON.stringify(stats));
  }
  return stats;
}
