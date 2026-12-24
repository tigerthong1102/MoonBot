import {cite,searchPayload} from "./web-search.mjs";
import {prioritized} from "./model-priority.mjs";
import {advertisedReasoning, reasoningBody, API_EFFORTS} from "../../server/drivers/compat-reasoning.ts";
import {advertisedImageInput} from "../../shared/model-image-input.ts";
import {efforts} from "./routes.mjs";
import catalog from "../../shared/browser-providers.json" with {type:"json"};

// Only the operator chooses origins. Never follow a credential-bearing redirect or
// retry with another vendor. An API key is a billing credential, not an identity.
const origins = {
  anthropic: "https://api.anthropic.com/v1", openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  grok:"https://api.grok.com/v1", deepseek:"https://api.deepseek.com",
  mistral:"https://api.mistral.ai/v1", kimi:"https://api.moonshot.ai/v1",
  qwen:"https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  minimax:"https://api.minimax.io/v1", glm:"https://api.z.ai/api/paas/v4",
  groq:"https://api.groq.com/openai/v1", openrouter:"https://openrouter.ai/api/v1"
};
export function provider(id) { return catalog.find(p => p.id === id); }
function connection(p,key,signal) {
  const host = p.id;
  if (key.startsWith("sk-or-") !== (host === "openrouter")) throw Error("Provider mismatch");
  const base = origins[host];
  if (!base) throw Error("Unsupported provider");
  const auth = host === "anthropic" ? {"x-api-key":key,"anthropic-version":"2023-06-01"} : {authorization:"Bearer "+key};
  return (path,payload) => fetch(base+path, {
    redirect:"manual",signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(115000)]) : AbortSignal.timeout(payload?115000:15000),
    method:payload?"POST":"GET",headers:{...auth,"content-type":"application/json"},
    ...(payload ? {body:JSON.stringify(payload)} : {})
  });
}
const listPath = id=>id==="openrouter"?"/models/user":"/models";
async function discover(p,call) {
  // User-scoped OpenRouter results respect routing and privacy restrictions.
  const res=await call(listPath(p.id));
  if(!res.ok) {
    await res.body?.cancel();
    return {status:res.status};
  }
  return {ids:chatModels(p,await res.json())};
}

export async function checkConnection(data) {
  const p = provider(data?.provider ?? "openai"), key = data?.key;
  if (!p || typeof key!=="string" || !/^[!-~]{12,512}$/.test(key) ||
      (p.id==="openai" && !/^sk-[A-Za-z0-9_-]+$/.test(key)) ||
      (p.service==="OpenRouter" && !key.startsWith("sk-or-")) ||
      (key.startsWith("sk-or-") && p.service!=="OpenRouter") ||
      (key.startsWith("sk-ant-") && p.id!=="anthropic") ||
      (key.startsWith("sk-api-") && p.id!=="minimax") ||
      (key.startsWith("xai-") && p.id!=="grok") ||
      (key.startsWith("AIza") && p.id!=="gemini") ||
      (key.startsWith("gsk_") && p.id!=="groq") ||
      (key.startsWith("sk-proj-") && p.id!=="openai")) return {error:422};
  const call=connection(p,key);
  const auto=data.autoModel===true;
  if(p.id==="openrouter"){
    const auth=await call("/key");
    if(!auth.ok){await auth.body?.cancel();return {error:auth.status===429?429:422};}
    if(!(await auth.json())?.data?.label)return {error:422};
    if(!auto) return {id:p.id,model:p.model,key};
  }
  const {ids,status}=await discover(p,call);
  if(status===429)return {error:429};
  let model=ids?.[0];
  if(!model && p.id==="openai" && [403,404].includes(status)){
    // A restricted project can sometimes retrieve only an individual model.
    const check=await call("/models/"+encodeURIComponent(p.model));
    await check.body?.cancel();
    if(!check.ok)return {error:check.status===429?429:422};
    if(auto || (data.model && data.model!==p.model))return {suggest:p.model};
    model=p.model;
  }
  if(!model)return {error:422};
  if(!auto){
    // Cached clients must confirm a change from the model they displayed.
    const wanted=data.model??p.model;
    if(ids?.includes(wanted))model=wanted;
    else if(wanted!==model)return {suggest:model};
  }
  return {id:p.id,model,key};
}
export async function answer({id,model,key,effort},instructions,messages,report=()=>{},onRejected,search=false,receipt,signal) {
  const p=provider(id);
  if (!p || !key || (search && id!=="openai")) return null;
  if (["qwen","minimax","glm"].includes(id) && !textFamilies[id].test(model)) return null;
  const call=connection(p,key,signal);
  const levels = effort === undefined ? [] : efforts(id,model);
  if (effort!==undefined && !levels.includes(effort)) return null;
  const thinking = effort === undefined ? {} : id==="anthropic"
    ? {output_config:{effort}}
    : reasoningBody({wire:id==="openai" || id==="openrouter" ? "nested":"flat",
      choices:levels.map(id=>({id,label:id}))},effort);
  const input=messages.map(m=>{
    const role=m.role==="bot"?"assistant":"user";
    if (!m.webImage || role!=="user") return {role,content:m.text};
    const pictures=Array.isArray(m.webImage)?m.webImage:[m.webImage];
    if (id==="openai") return {role,content:[{type:"input_text",text:m.text},...pictures.map(image_url=>({type:"input_image",image_url}))]};
    const images=pictures.map(url=>id==="anthropic"
      ? {type:"image",source:{type:"base64",media_type:"image/jpeg",data:url.split(",")[1]}}
      : {type:"image_url",image_url:{url}});
    return {role,content:[{type:"text",text:m.text},...images]};
  });
  const res=id==="openai" ? await call("/responses",{model,store:false,instructions,input,...(search && searchPayload()),...thinking}) :
    id==="anthropic" ? await call("/messages",{model,system:instructions,messages:input,max_tokens:8192,...thinking}) :
    await call("/chat/completions",{model,messages:[{role:"system",content:instructions},...input],...thinking});
  if (!res.ok) {
    await res.body?.cancel();
    if ([400,401,402,403,404,413,415,422,429].includes(res.status)) onRejected?.(res.status);
    return null;
  }
  const result=await res.json();
  // Accounting must never cause a retry of a successful, billable turn.
  try {receipt?.(result,res.headers);} catch { /* Preserve the reply. */ }
  const usedIn=result.usage?.input_tokens??result.usage?.prompt_tokens;
  const usedOut=result.usage?.output_tokens??result.usage?.completion_tokens;
  if ([usedIn,usedOut].every(n=>Number.isSafeInteger(n)&&n>=0)) report({input:usedIn,output:usedOut});
  if (search && !result.output?.some(item=>item.type==="web_search_call" && item.status==="completed"))return null;
  if (id==="openai") return result.status==="completed" ? result.output.filter(item=>item.type==="message").flatMap(m=>m.content)
    .filter(c=>c.type==="output_text"||c.type==="refusal").map(c=>c.type==="refusal" ? c.refusal : cite(c)).join("\n").trim() : null;
  if (id==="anthropic") return result.stop_reason!=="max_tokens" ? result.content.filter(c=>c.type==="text").map(c=>c.text).join("\n").trim() : null;
  const choice=result.choices?.[0];
  if (choice?.finish_reason && choice.finish_reason!=="stop") return null;
  return choice?.message?.content?.replace(/^\s*<think>[\s\S]*?<\/think>\s*/,"").trim();
}

// Models are scoped to the connected credential. Only expose endpoints that
// can accept this adapter's normal text request, never image, audio or live IDs.
const textFamilies = {
  openai: /^(?:gpt-(?:4o|4\.1|(?:[5-9]|[1-9]\d{1,2})(?:\.\d+)?)(?:-(?:mini|nano|pro|luna|sol|terra|astra))?|o[134](?:-mini)?)(?:-\d{4}-\d{2}-\d{2})?$/,
  anthropic: /^claude-(sonnet|haiku|opus)-[\w.-]+$/,
  gemini: /^gemini-[\d.]+-(?:flash(?:-lite)?|pro)(?:-preview(?:-\d{2}-\d{2})?)?$/,
  grok: /^grok-(?:vision-beta|[\d.]+)(?:-(?:vision|fast|mini|fast-(?:non-)?reasoning))?$/,
  deepseek: /^deepseek-(?:chat|reasoner|flash|v[\d.]+(?:-flash|-pro)?)$/,
  mistral: /^(?:pixtral-(?:12b|large)|mistral-(?:small|medium|large)|magistral-(?:small|medium)|ministral-\d+b)-latest$/,
  kimi: /^kimi-k\d+(?:\.\d+)?(?:-(?:pro|code)(?:-highspeed)?)?$/,
  groq: /^(?:openai\/gpt-oss-|llama-|meta-llama\/llama-|qwen\/qwen)[\w.-]+$/i,
  qwen: /^qwen(?:[\d.]*-vl-(?:plus|max|flash|[\d.]+b)|-plus|-turbo|-max|-flash|[3-9][\d.]*-(?:plus|flash|max|coder|[\d.]+b))[\w.-]*$/i,
  glm: /^glm-[\d.]+v?(?:-(?:air|flash|plus|turbo|lite|pro|[0-9]{4,}))*$/i,
  minimax: /^minimax-m[\d.]+(?:-highspeed|-flash|-lightning)?$/i,
  openrouter: /^(?:openai\/gpt-|anthropic\/claude-|google\/gemini-|qwen\/qwen|deepseek\/deepseek-|x-ai\/grok-|minimax\/minimax-m|z-ai\/glm-)[\w.-]+(?::free)?$/i,
};
export function chatModels(p, payload) {
  const usable = textFamilies[p.id];
  if (!Array.isArray(payload?.data) || !usable) return [];
  const models = new Map();
  for (const item of payload.data) {
    if (typeof item?.id!=="string") continue;
    const id=item.id.replace(/^models\//,"");
    if (id==="kimi-k2.5" || id==="gemini-2.5-flash" || id==="deepseek-v4-flash") continue;
    if (/(?:codex|computer-use|deep-research|search-api|transcri|healthcare|instruct-search|robotics)/i.test(id)) continue;
    const vision = advertisedImageInput(item) === true && /^[-a-z0-9.]+\/[-a-z0-9.]+(?::free)?$/i.test(id) && p.id==="openrouter";
    if (id.length>100 || (!usable.test(id) && !vision) || /(?:image|audio|tts|video|realtime|embed|moderation|preview-search|rerank|instruct-search|asr|omni|ocr|translat|guard|voice|live|speech)/i.test(id)) continue;
    const modes=[item.architecture?.output_modalities ?? item.output_modalities,item.architecture?.input_modalities ?? item.input_modalities];
    if (modes.some(m=>m!==undefined && (!Array.isArray(m)||!m.includes("text"))) || item.capabilities?.completion_chat===false) continue;
    models.set(id,{id,created:item.created});
  }
  // Prefer current aliases, keeping a dated version if no such alias exists.
  return prioritized(p.id,[...models.values()]).filter(id=>!/-\d{4}-\d\d-\d\d$/.test(id)||!models.has(id.slice(0,-11)))
    .slice(0,170);
}

const recent = new Map();
export async function availableCatalog(info, fresh=false) {
  const p = provider(info.id);
  const key = info.key;
  const slot = p.id+":"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key)))).join(".");
  const old=recent.get(slot);
  if (!fresh && old?.until>Date.now()) return old;
  try {
    const res=await connection(p,key)(listPath(p.id));
    if (res.ok) {
      const payload=await res.json();
      const ids=chatModels(p,payload);
      if (ids.length) {
        if (recent.size>=128) recent.delete(recent.keys().next().value);
        const supported = new Map(), images = new Map();
        const allowed = new Set(ids);
        for (const row of payload.data) {
          const id=row?.id?.replace?.(/^models\//,"");
          if (!allowed.has(id)) continue;
          const vision=advertisedImageInput(row);
          if (vision!==undefined) images.set(id,vision);
          const caps = advertisedReasoning(row);
          if (p.id==="openrouter") {
            const nested = row.supported_parameters?.includes?.("reasoning");
            const choices = nested && caps ? caps.choices.map(c=>c.id) : [];
            supported.set(row.id, API_EFFORTS.filter(level=>choices.includes(level)));
          } else if (caps && !caps.inferred) {
            supported.set(row.id,efforts(p.id,row.id).filter(level=>caps.choices.some(c=>c.id===level)));
          }
        }
        const result={ids,supported,images,until:Date.now()+120000};
        recent.set(slot,result);
        return result;
      }
    } else await res.body?.cancel();
  } catch { /* Restricted projects may only permit sending to the verified default. */ }
  return {ids:[info.model],supported:new Map()};
}

export async function availableModels(info, fresh=false) {
  return (await availableCatalog(info,fresh)).ids;
}

// Explicit refresh only. Return numbers and units, never provider metadata,
// credits belonging to a different key, or raw upstream errors.
export async function remaining(info) {
  if (!info || !["deepseek","openrouter","kimi"].includes(info.id))return [];
  const call=connection(provider(info.id),info.key);
  const read=async path=>{
    try {
      const r=await call(path);
      if(!r.ok){await r.body?.cancel();return;}
      return await r.json();
    } catch {return;}
  };
  if(info.id==="kimi"){
    // The international Moonshot API reports USD, not the Chinese site's CNY.
    const result=await read("/users/me/balance");
    const value=result?.data?.available_balance;
    return Number.isFinite(value) && !result?.error ? [{kind:"credit",currency:"USD",value}] : [];
  }
  if(info.id==="deepseek"){
    const result=await read("/user/balance");
    if(!Array.isArray(result?.balance_infos))return [];
    return result.balance_infos.filter(i=>["USD","CNY"].includes(i?.currency) &&
      /^-?\d{1,12}(\.\d{1,12})?$/.test(String(i.total_balance))).slice(0,2)
      .map(i=>({kind:"credit",currency:i.currency,value:Number(i.total_balance)}));
  }
  const [credits,key]=await Promise.all([read("/credits"),read("/key")]);
  const {total_credits,total_usage}=credits?.data??{};
  const cap=key?.data?.limit_remaining;
  return [
    ...(Number.isFinite(total_credits) && Number.isFinite(total_usage) ?
      [{kind:"credit",currency:"USD",value:total_credits-total_usage}]:[]),
    ...(Number.isFinite(cap)?[{kind:"key",currency:"USD",value:cap}]:[])
  ];
}
