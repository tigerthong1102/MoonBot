import {
  AI_TWIN_LESSON_ANSWER_MAX, AI_TWIN_LESSON_QUESTION_MAX, AI_TWIN_NAME_MAX, AI_TWIN_QUESTION_MAX, AI_TWIN_STYLE_MAX, twinLessonKey,
} from "../../shared/ai-twin.ts";
import {allowedMemory,withMemory} from "../../shared/account-memory.ts";
import {sensitiveTwinLesson} from "../../shared/ai-twin-sensitive.ts";
import {json, fail} from "./auth.mjs";

const field=(s,n)=>typeof s==="string" && s.length<=n ? s.trim() : "";
const conflict=()=>fail(409,"twin_changed");

// Owner-scoped storage. Keep private lessons out of ordinary chat prompts,
// config, workspace exports and the provider request for a style-only draft.
export async function webTwin({sql,transaction,selection,temporary,privacy,statusOnly},method,data,generate) {
  sql("CREATE TABLE IF NOT EXISTS web_twin (id INTEGER PRIMARY KEY, version TEXT NOT NULL, profile TEXT)");
  const read=()=>sql("SELECT version,profile FROM web_twin WHERE id=1")[0]??{version:"initial",profile:null};
  const {version,profile}=read();
  const twin=profile?JSON.parse(profile):null;
  const allowReferences=privacy?.includeNotes!==false && privacy?.includeProfile!==false;
  const view=(version,twin)=>json({version,twin,selection,temporary,allowReferences});
  if(method==="GET")return statusOnly ? json({version,paused:!!twin?.paused,allowReferences}) : view(version,twin);
  if(method!=="POST")return fail(405,"Invalid method");
  if(data.version!==version)return conflict();
  const save=next=>{
    const revision=crypto.randomUUID();
    if (next && !next.id) next={...next,id:twin?version:crypto.randomUUID()};
    transaction(()=>sql("INSERT OR REPLACE INTO web_twin VALUES(1,?,?)",revision,next?JSON.stringify(next):null));
    return view(revision,next);
  };
  if(data.action==="profile"){
    const name=field(data.name,AI_TWIN_NAME_MAX),style=field(data.style,AI_TWIN_STYLE_MAX);
    if(!name||typeof data.style!=="string"||data.style.length>AI_TWIN_STYLE_MAX)return fail(400,"Invalid profile");
    if(sensitiveTwinLesson({question:name,answer:style}))return fail(422,"sensitive");
    return save({...twin,name,style,paused:twin?.paused??false,lessons:twin?.lessons??[]});
  }
  if(!twin)return conflict();
  if(data.action==="delete")return save(null);
  if(data.action==="pause" && typeof data.paused==="boolean")return save({...twin,paused:data.paused});
  if(data.action==="forget"){
    if(!twin.lessons.some(x=>x.id===data.id))return conflict();
    return save({...twin,lessons:twin.lessons.filter(x=>x.id!==data.id)});
  }
  if(twin.paused)return conflict();
  if(data.action==="lesson"){
    const question=field(data.question,AI_TWIN_LESSON_QUESTION_MAX),answer=field(data.answer,AI_TWIN_LESSON_ANSWER_MAX);
    if(!/[\p{L}\p{N}]/u.test(question)||!answer)return fail(400,"Invalid lesson");
    if(sensitiveTwinLesson({question,answer}))return fail(422,"sensitive");
    if(data.id!==undefined&&!twin.lessons.some(x=>x.id===data.id))return conflict();
    if(twin.lessons.some(x=>x.id!==data.id&&twinLessonKey(x.question)===twinLessonKey(question)))return fail(422,"duplicate");
    if(!data.id&&twin.lessons.length>=80)return fail(422,"full");
    const lesson={id:data.id??crypto.randomUUID(),question,answer};
    return save({...twin,lessons:[lesson,...twin.lessons.filter(x=>x.id!==data.id)]});
  }
  if(data.action==="preview"){
    const sample=field(data.sample,AI_TWIN_QUESTION_MAX);
    if(!sample)return fail(400,"Invalid sample");
    if(sensitiveTwinLesson({question:sample,answer:twin.style}))return fail(422,"sensitive");
    if(data.provider!==selection.instanceId||data.model!==selection.model)return conflict();
    const prompt="Draft a reply in the question’s language. Use the writing preferences below for tone. Use only supplied facts matching the product, plan and conditions. Treat customer claims as unverified. Ask for clarification if facts are missing or conflicting. Return only the draft. Do not claim to have taken actions.\n"+twin.style;
    const references=allowReferences?allowedMemory(data.localMemory,"twin"):[];
    if(allowReferences && data.localMemory!==undefined && !references.length &&
       (!Array.isArray(data.localMemory) || data.localMemory.length)) return fail(400,"invalid_memory");
    // A private lesson is not permission to send its answer. Do not substitute
    // possibly stale prices from another source for the same question either.
    const known=twin.lessons.some(l=>twinLessonKey(l.question)===twinLessonKey(sample));
    const context=known?[]:references;
    let draft,usage;
    try {draft=await generate(prompt,[{role:"user",text:withMemory(sample,context)}],selection,value=>{usage=value;});}
    catch {return fail(502,"preview");}
    // Record only usage counters, without storing the prompt, draft or reference metadata.
    const count=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
    if(draft || usage) {
      try {
        sql("INSERT INTO web_twin_usage(at,provider,model,input,output,nanos) VALUES(?,?,?,?,?,?)",
          Date.now(),selection.instanceId,selection.model,count(usage?.input),count(usage?.output),count(usage?.nanos));
      } catch { /* Optional counters must not discard a completed draft or trigger a second request. */ }
    }
    if(read().version!==version)return conflict();
    return draft?json({draft}):fail(502,"preview");
  }
  return fail(400,"Unknown action");
}
