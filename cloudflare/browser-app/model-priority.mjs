// Compare versions only within a model family. Hosts listing several vendors
// have no common version scale. Prefer general-purpose flagship tiers, then
// their release metadata. Retain a deterministic order if dates are missing.
function rank(host,item) {
  const id=item.id.toLowerCase().replace(/^models\//,"");
  const slug=id.split("/").pop().replace(/:free$/,"");
  const family=slug.split("-")[0].replace(/\d.*$/,"");
  const date=slug.match(/-(20\d\d-\d\d-\d\d|20\d{6})$/)?.[1];
  const name=date ? slug.slice(0,-date.length-1) : slug;
  const version=name.match(/\d+(?:[.-]\d{1,2}(?!\d))*/)?.[0]?.split(/[.-]/).map(Number) ?? [];
  const params=Number(name.match(/(?:^|-)(\d+)b\b/)?.[1]||0);
  const small=/lite|nano|turbo|lightning/.test(name) ? 1 :
    /\bmini\b|coder|code\b|small|haiku|swift|flash|fast|air\b|light\b|luna/.test(name) ? 2 :
    /medium|sonnet|plus|sol\b|highspeed/.test(name) ? 3 : 0;
  const tier=small || (/astra|opus|max\b|pro\b|large/.test(name) ? 6 : /terra|reasoner/.test(name) ? 5 : 4);
  const time=validCreated(item.created) ?? 0;
  // Some families use tier aliases (qwen-max, mistral-large-latest)
  // rather than an explicit generation number.
  const revision=family==="ministral" ? [] : version;
  const gen=[revision[0]||0,revision[1]||0,revision[2]||0];
  const sameVendor=["qwen","mistral","deepseek"].includes(host) ? [tier,...gen] :
    [gen[0],Number(tier>=4),...gen.slice(1),tier];
  const mixed=["openrouter","groq"].includes(host);
  const cross=[tier,time,params];
  if (host==="openai") return [Number(tier>=4),...gen,tier,Number(!date),time];
  return [mixed ? Number(!/preview|experimental|beta/.test(slug)) : 1,
    ...(mixed ? cross : sameVendor),params,Number(!date),Number((date||"").replaceAll("-","")),time];
}
// Undefined means the vendor omitted the timestamp. Null means it supplied invalid metadata.
export function validCreated(value, now=Date.now()) {
  if (value === undefined) return undefined;
  return typeof value==="number" && Number.isSafeInteger(value) && value>0 && value<=Math.floor(now/1000) ? value : null;
}
export function catalogCreation(item,now=Date.now()) {
  const unix=Object.hasOwn(item,"created") ? validCreated(item.created,now) : undefined;
  let iso;
  if (Object.hasOwn(item,"created_at")) {
    const raw=item.created_at;
    if (typeof raw!=="string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) iso=null;
    else {
      const date=Date.parse(raw);
      const day=new Date(raw.slice(0,10)+"T00:00:00Z");
      iso=!Number.isFinite(date) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==raw.slice(0,10)
        ? null : validCreated(Math.floor(date/1000),now);
    }
  }
  if(unix===null || iso===null || (unix!==undefined && iso!==undefined && unix!==iso)) return null;
  return unix??iso;
}
export function prioritized(host,models,{automatic=false,preferred}={}) {
  const decorated=models.map(item=>({...item,created:validCreated(item.created)}));
  const candidates=automatic ? decorated.filter(item=>item.created!==null && !(host==="openrouter" && item.id==="openrouter/auto")) : decorated;
  const comparable=candidates.length>0 && candidates.every(item=>typeof item.created==="number");
  const scores=new Map(candidates.map(item=>[item.id,[
    Number(item.created!==null), ...(comparable?[item.created,Number(item.id===preferred)]:[]),
    ...rank(host,item)]]));
  return [...scores.keys()].sort((a,b)=>{
    const x=scores.get(a),y=scores.get(b);
    for(let n=0;n<x.length;n++) if(x[n]!==y[n]) return y[n]-x[n];
    return a<b?-1:a>b?1:0;
  });
}
