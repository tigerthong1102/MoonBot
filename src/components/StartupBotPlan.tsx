import { PlanAllowanceMeter } from "./PlanAllowanceMeter";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { autoRoute, modelMatcher, modelSearchHint, planEndLabel, planNames, popularModels, rankedModels } from "./paid-models";
import { BrowserPlanLinks, type BrowserPlanEntry } from "./BrowserPlanLinks";
import { usePlanComposerFiles } from "./PlanComposerFiles";
import { ArrowLeftRight, ArrowUp, Search, X, Plus, ChevronDown, ChevronRight, Check, Clock3, Copy, Sparkles, Square } from "lucide-react";
import { createPortal } from "react-dom";
import { randomUuid } from "@/lib/random-uuid";
import { useCopyFeedback } from "@/lib/copy-text";
import { serverFetch } from "@/lib/relay-server";
import { activeLocale, intlLocale, t } from "@/lib/i18n";

function modelLabel(id:string){
  if(id===autoRoute)return "Smart Auto";
  const label=popularModels.get(id); if(label)return label;
 return (id.split("/").pop()??id).replace(/^gpt-/,"GPT-").replace(/^claude-/,"Claude ").replace(/^deepseek-v/,"DeepSeek V")
  .replace(/-0813$/,"").replace(/^qwen(\d)/,"Qwen $1").replace(/-max$/," Max").replace(/^gemini-/,"Gemini ").replace(/^grok-/,"Grok ")
  .replace(/^mistral-large-4-0/,"Mistral Large 4.0").replace(/^kimi-k/,"Kimi K")
  .replace(/(\d)-(astra|sol|terra|flash|luna|pro|mini|carbon|argon|neon|hydrogen)/,"$1 $2")
  .replace(/(opus|sonnet|haiku)-(\d)/,"$1 $2").replaceAll(/\b[a-z]/g,c=>c.toUpperCase());
}
type Plan = { ready: true; plan: keyof typeof planNames; autoRenew?: boolean; canPrepare?: boolean; email: string; ends: number; remaining: number; creditAvailable?: boolean;
  models: string[]; attachments?:boolean; images?:boolean; imageModels?:string[]; exhausted?:boolean; chatScope?:string; defaultModel?:string; directory?:string[]; next?: number; settling: boolean; pending?: boolean; review?: boolean; reconciling?: boolean; receiptReview?: boolean; via: "app" | "purchase" };
// Tab-local metadata only. Never retain prompts, media or identity details in settings.
let lastReply: {scope:string; ends:number; plan:string; model:string} | undefined;
const api = "/api/web/startupbot-plan";
const billing = "https://startupbot.ai/billing/plan/";
const signalKey = "sb.plan.refresh.v1";
const returnFromBilling = typeof location !== "undefined" && location.hash === "#plan-updated";
if (returnFromBilling && location.origin === "https://app.startupbot.ai") {
  history.replaceState(history.state, "", location.pathname + location.search);
  try { localStorage.setItem(signalKey,String(Date.now())); } catch { /* Private browser */ }
}
const recentPurchase = () => {
  if (returnFromBilling) return true;
  try { return Number(localStorage.getItem(signalKey)) > Date.now()-3600000; } catch { return false; }
};
async function purchase(action: "status" | "draft", body: unknown, signal: AbortSignal) {
  return serverFetch(billing+action,{method:"POST",credentials:"include",redirect:"error",cache:"no-store",
    body:JSON.stringify(body),headers:{"Content-Type":"application/json"},signal});
}
async function membership(signal: AbortSignal): Promise<Plan|null> {
  const res = await serverFetch(api,{cache:"no-store",redirect:"error",signal});
  if (res.status===401||res.status===403) return null;
  if (!res.ok) throw Error("status_unavailable");
  let info = await res.json();
  if (info.via==="purchase" && recentPurchase()) {
    const scoped = await purchase("status",{},signal);
    if (scoped.status===401||scoped.status===403) return null;
    if (!scoped.ok) throw Error("status_unavailable");
    info = await scoped.json();
  }
  // Payment settlement and temporary provider outages cannot prove that the
  // account lost its plan. Keep the draft concealed until ownership is known.
  if(info.ready===false && (info.pending===true || info.paid===true || info.review===true))
    throw Error("plan_pending");
  if(info.ready!==true || typeof info.plan!=="string" || !Object.hasOwn(planNames,info.plan) ||
    !(info.ends>Date.now()) || !Number.isFinite(info.remaining))return null;
  if(!Array.isArray(info.models) || !info.models.length ||
     !info.models.every((model:unknown)=>typeof model==="string" && model.trim()))throw Error("status_unavailable");
  return info;
}

class PlanSizeError extends Error {}

async function readPlanReply(res:Response,onChunk:(text:string)=>void){
  if(!res.ok)throw Error("plan_unavailable");
  let rejectedSize=false;
  if(!res.headers.get("content-type")?.startsWith("application/x-ndjson"))return res.json();
  if(!res.body)throw Error("missing_body");
  const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();
  let answer="",line="",complete=false,historyTruncated=false,truncated=false,actualModel:string|undefined;
  try{
    for(;;){
      const part=await reader.read();if(part.done)break;
      line+=part.value;
      const lines=line.split("\n");line=lines.pop()!;
      for(const value of lines){
        if(!value.trim())continue;
        const frame=JSON.parse(value);
        if(!complete&&!answer&&!rejectedSize&&frame.error==="too_large"&&Object.keys(frame).length===1){
          rejectedSize=true;
          continue;
        }
        if(rejectedSize||complete||frame.error||(frame.done===true&&frame.text!==undefined))throw Error("incomplete_response");
        if(frame.done===true){complete=true;historyTruncated=frame.historyTruncated===true;truncated=frame.truncated===true;if(typeof frame.model==="string")actualModel=frame.model}
        else if(typeof frame.text==="string"&&frame.text){answer+=frame.text;onChunk(answer)}
        else throw Error("invalid_response");
      }
    }
  } finally {reader.releaseLock()}
  if(rejectedSize&&!line.trim())throw new PlanSizeError();
  if(!complete||(!answer.trim()&&!truncated)||line.trim())throw Error("incomplete_response");
  return {reply:answer,actualModel,historyTruncated,truncated};
}

function AnswerTools({answer,first,total}:{answer:string;first:number;total:number}){
  const {state,copy}=useCopyFeedback(answer);
  const label=t("paidChat.copyAnswer");
  const duration=t("paidChat.responseTime");
  return <div className="mt-1 flex items-start gap-1 text-xs text-ink-secondary">
    <button type="button" aria-label={label} title={label} className="grid size-10 place-items-center rounded-xl hover:bg-ink/5"
      onClick={copy}>
      {state==="copied"?<Check size={15}/>:<Copy size={15}/>}
    </button>
    {state!=="idle"&&<span role="status" className="self-center">{state==="copied"?t("chat.copyMessageDone"):t("paidChat.copyManually")}</span>}
    <details><summary className="grid size-10 cursor-pointer list-none place-items-center rounded-xl hover:bg-ink/5" title={duration} aria-label={duration}><Clock3 size={15}/></summary>
    <div className="rounded-xl bg-ink/5 px-3 py-2 tabular-nums">{t("paidChat.timing",{first,total})}</div></details>
  </div>;
}

function PlanAllowance({plan, reserved, showTitle = true, opensDialog = false}: {plan: Plan; reserved: boolean; showTitle?: boolean; opensDialog?: boolean}) {
  const locale = intlLocale();
  const date = (at: number) => new Date(at).toLocaleString(locale, {dateStyle:"medium", timeStyle:"short"});
  return <span className="flex min-w-0 flex-col gap-2 text-start text-sm [overflow-wrap:anywhere]">
    {showTitle && <span className="flex items-center justify-between gap-2">
      <b>{t("paidChat.planTitle", {plan:planNames[plan.plan]})}</b>
      {opensDialog && <ChevronRight aria-hidden size={16} className="shrink-0 text-ink-secondary rtl:rotate-180"/>}
    </span>}
    <PlanAllowanceMeter remaining={reserved ? undefined : plan.remaining}/>
    <span className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-ink-secondary">
      {!!plan.next && plan.next < plan.ends && <span>{t("paidChat.resets")} · {date(plan.next)}</span>}
      <span>{t(planEndLabel(plan.autoRenew))} · {date(plan.ends)}</span>
    </span>
  </span>;
}

export function StartupBotPlan({detail=false,home=false,verifyOnSignIn=false,onMenuPlan,children,languagePicker,draft="",onDraftTaken,confirmExit,agent}:{
  detail?:boolean;home?:boolean;verifyOnSignIn?:boolean;children?:ReactNode;languagePicker?:ReactNode;draft?:string;agent?:ReactNode
  onMenuPlan?(entry?:BrowserPlanEntry):void;onDraftTaken?(draft:string):void;confirmExit?:Ref<()=>boolean>
}) {
  const [loading,setLoading]=useState((home||detail)&&location.origin==="https://app.startupbot.ai");
  const firstCheck = useRef(home && (verifyOnSignIn || returnFromBilling));
  const [concealed,setConcealed] = useState(false);
  const [plan,setPlan] = useState<Plan|null>(null);
  const [opened,setOpened] = useState(false);
  const [model,setModel] = useState("");
  const [text,setText] = useState("");
  const [turns,setTurns]=useState<{model:string;fileNames?:string[];question:string;answer:string;historyTruncated:boolean;truncated:boolean;first:number;total:number}[]>([]);
  const [progress,setProgress]=useState("");
  const chatWidth={width:"min(100%, 790px)"};
  const input=useRef<HTMLTextAreaElement>(null);
  const focusComposer=()=>{if(!window.matchMedia?.("(pointer: coarse)").matches)input.current?.focus({preventScroll:true})};
  const scroll=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  const bottom=useRef<HTMLDivElement>(null);
  const [showModels,showList]=useState(false);
  const [query,filter]=useState("");
  const picker=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!showModels){filter("");return}
    const hide=(e:Event)=>{if(!picker.current?.contains(e.target as Node))showList(false)};
    const key=(e:KeyboardEvent)=>{if(e.key==="Escape"){showList(false);trigger.current?.focus()}};
    document.addEventListener("pointerdown",hide);document.addEventListener("focusin",hide);document.addEventListener("keydown",key);
    const target=window.matchMedia?.("(pointer: coarse)").matches?"[role=menuitemradio][aria-checked=true]":"input";
    picker.current?.querySelector<HTMLElement>(target)?.focus({preventScroll:true});
    return ()=>{document.removeEventListener("pointerdown",hide);document.removeEventListener("focusin",hide);document.removeEventListener("keydown",key)};
  },[showModels]);
  const [busy,setBusy] = useState(false);
  const [retry,setRetry] = useState(false);
  const blocked = !!plan && (
    [plan.settling, plan.receiptReview, plan.pending, plan.review].some(value => value !== undefined && value !== false) ||
    (plan.reconciling !== undefined && typeof plan.reconciling !== "boolean") ||
    (plan.reconciling === true && (plan.settling !== false || plan.receiptReview !== false || plan.remaining === 0))
  );
  const reserved = blocked || !!plan?.reconciling;
  const noAllowance = !!plan && plan.remaining <= 0 &&
    !(plan.remaining === 0 && plan.creditAvailable === true && !plan.exhausted && !reserved);
  const [error,setError] = useState("");
  const pending = useRef<{id:string;controller:AbortController}|null>(null);
  useEffect(()=>()=>{pending.current?.controller.abort();pending.current=null},[]);
  const [unverified,setUnverified]=useState(false);
  const [awaitingPlan,setAwaitingPlan]=useState(false);
  const [editing,setEditing]=useState(false);
  const lastEdit=useRef(0);
  const warm = useRef({at:0,key:""});
  // Only the model identifier is needed. Neither text nor conversation history leaves on focus.
  function prepare(chosen:string){
    if(unverified||!home||!plan||plan.canPrepare===false||plan.ends<=Date.now()||!chosen||pending.current||blocked||noAllowance)return;
    const key=previous.current+"/"+chosen,at=Date.now();
    if(warm.current.key===key && at-warm.current.at<8000)return;
    const attempt={key,at};warm.current=attempt;
    const body={prepare:true,model:chosen},signal=AbortSignal.timeout(12000);
    const task=plan.via==="purchase"?purchase("draft",body,signal):serverFetch(api,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),cache:"no-store",redirect:"error",signal});
    const missed=()=>{if(warm.current===attempt)warm.current={key,at:at-6000}};
    void task.then(async r=>{if(!r.ok||(await r.json()).prepared!==true)missed()}).catch(missed);
  }
  const prime=useRef(prepare);prime.current=prepare;
  useEffect(()=>{
    if(home&&plan?.ready&&model===autoRoute&&!document.hidden&&!unverified&&!concealed)prime.current(model);
  },[home,model,plan?.email,plan?.plan,plan?.ends,plan?.canPrepare,blocked,noAllowance,unverified,concealed]);
  useEffect(()=>{
    if(!editing||!text.trim()||busy||!model||!plan?.ready)return;
    const then=lastEdit.current,key=previous.current+"/"+model;
    const timer=window.setTimeout(()=>{
      if(!document.hidden&&!pending.current&&lastEdit.current===then&&Date.now()-then<12000&&warm.current.key===key)prime.current(model);
    },Math.max(0,warm.current.at+8200-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[editing,text,busy,model,plan?.ready,plan?.email]);
  const selection=useRef<[number,number,"forward"|"backward"|"none"]|null>(null);
  useLayoutEffect(()=>{
    const field=input.current;if(!field)return;
    field.style.height="auto";
    field.style.height=Math.max(44,field.scrollHeight)+"px";
    const restore=selection.current;selection.current=null;
    if(restore&&document.activeElement===document.body){
      field.focus({preventScroll:true});
      field.setSelectionRange(...restore);
    }
  },[text,busy,plan?.email,unverified,concealed]);
  const modal = useRef<HTMLDialogElement>(null);
  const previous = useRef("");
  const seq = useRef(0);
  const checking = useRef(false);
  const [checkingAccount,setCheckingAccount] = useState(false);
  const files=usePlanComposerFiles({
    text, scope:home&&plan?.chatScope?previous.current:undefined,
    enabled:!!(home&&plan?.chatScope&&plan.attachments), images:plan?.images===true && (!plan.imageModels || plan.imageModels.includes(model)),
    busy, checking:checkingAccount, error:setError,
    extract:()=>{const ocr=t("chat.file.prompt");setText(q=>q.includes(ocr)?q:q.trim()?ocr+"\n"+q:ocr);focusComposer()},
  });
  const clearFiles=useRef(files.clear);clearFiles.current=files.clear;
  const unfinished=!!(home && plan && (text || busy || retry || files.pending || files.payload));
  useImperativeHandle(confirmExit,()=>()=>!unfinished || window.confirm(t("paidChat.confirmExit")),[unfinished]);
  const [otherSource,setOtherSource]=useState<string>();
  const [eligible,setEligible]=useState(false);
  const [backup,setBackup]=useState<string>();
  const depleted=noAllowance && !reserved;
  // An interrupted stream, unverified account or outstanding hold does not authorize another charge.
  const canSwitch=depleted && plan?.exhausted===true && plan.creditAvailable!==true && !turns.length && !busy && !checkingAccount && !concealed && !unverified &&
    !text && !files.pending && !files.payload && !error && !retry && !opened && !showModels && !!backup;

  useEffect(()=>{
    if(!home||plan?.via!=="app"||!plan.chatScope||(!showModels&&!opened&&!canSwitch))return;
    const controller=new AbortController();
    void serverFetch("/api/web/provider",{headers:{"x-startupbot-backup":"1"},cache:"no-store",redirect:"error",signal:controller.signal})
      .then(r=>r.ok?r.json():undefined).then(data=>{
        if(controller.signal.aborted)return;
        const provider=data?.connected&&typeof data.provider==="string"&&typeof data.model==="string"?
          data.provider+" · "+data.model:undefined;
        const single=!!provider && data.singleSource===true;
        setOtherSource(provider);setEligible(single);
        if(!single || provider!==backup)setBackup(undefined);
        if(canSwitch && single && provider===backup && !pending.current && !checking.current && !files.capturingNow() &&
          !input.current?.value && !document.hidden && plan.ends>Date.now() && (!plan.next || plan.next>Date.now()))location.assign("/");
      }).catch(()=>{if(!controller.signal.aborted){setOtherSource(undefined);setEligible(false);setBackup(undefined)}});
    return ()=>controller.abort();
  },[home,showModels,opened,plan?.via,plan?.chatScope,canSwitch,backup]);
  const draftRef=useRef<string|null>(draft);if(draftRef.current!==null)draftRef.current=draft;
  const refresh = useCallback(async()=>{
    const id=++seq.current;
    checking.current=true;setCheckingAccount(true);
    let waiting=false;
    const next=await membership(AbortSignal.timeout(15000)).catch((error:unknown)=>{
      waiting=error instanceof Error && error.message==="plan_pending";
      return undefined;
    });
    if(id!==seq.current)return;
    checking.current=false;setCheckingAccount(false);setConcealed(false);
    // Transport failures cannot prove a sign-out. Keep paid drafts in memory only.
    if(next===undefined){
      setLoading(false);
      if(detail || waiting || firstCheck.current || previous.current){
        setAwaitingPlan(waiting);setUnverified(true);showList(false);setOpened(false);setEditing(false)}
      return;
    }
    firstCheck.current=false;
    setUnverified(false);
    const priorAccount=previous.current;
    const token=next?JSON.stringify([next.via,next.chatScope,next.email,next.plan,next.ends]):"";
    if(previous.current!==token){
      if(priorAccount){clearFiles.current();setOtherSource(undefined);setBackup(undefined);lastReply=undefined}
      pending.current?.controller.abort();pending.current=null;setBusy(false);setRetry(false);selection.current=null;
      const accepted=next?draftRef.current:null;
      draftRef.current=null;
      setText(accepted??"");
      if(accepted)onDraftTaken?.(accepted);
      setEditing(false);warm.current={at:0,key:""};setTurns([]);setProgress("");setError("");showList(false);setOpened(false);previous.current=token;
    }
    setPlan(next);setLoading(false);
    if(next)setModel(m=>token===priorAccount?(next.models.includes(m)?m:""):
      next.models.includes(autoRoute)?autoRoute:"");
  },[detail,onDraftTaken]);
  useEffect(()=>{
    if(location.origin!=="https://app.startupbot.ai")return;
    const visible=()=>{if(!document.hidden&&!pending.current)void refresh()};
    // A different tab may have switched the cookie owner. Immediately hide
    // drafts and answers, even if a stream is still finishing in the background.
    const verifyOwner=()=>{
      const field=input.current;
      if(field&&document.activeElement===field)selection.current=[field.selectionStart,field.selectionEnd,field.selectionDirection];
      if(previous.current){checking.current=true;setConcealed(true);showList(false);setOpened(false)}
      void refresh();
    };
    const changed=(e:StorageEvent)=>{if(e.key===null||e.key===signalKey)verifyOwner()};
    const resume=()=>{if(!document.hidden)verifyOwner()};
    visible();
    const timer=setInterval(()=>{if(!checking.current)visible()},(plan?.settling||plan?.reconciling)?7000:60000);
    window.addEventListener("focus",resume);
    window.addEventListener("pageshow",resume);
    window.addEventListener("storage",changed);
    document.addEventListener("visibilitychange",resume);
    return ()=>{seq.current++;clearInterval(timer);
      window.removeEventListener("focus",resume);window.removeEventListener("pageshow",resume);
      window.removeEventListener("storage",changed);document.removeEventListener("visibilitychange",resume)};
  },[refresh,!!plan?.settling,!!plan?.reconciling]);
  useEffect(()=>{
    if(!home || !unverified || !awaitingPlan || location.origin!=="https://app.startupbot.ai")return;
    let attempts=0;
    const timer=setInterval(()=>{
      if(document.hidden || checking.current || pending.current)return;
      if(++attempts===6)clearInterval(timer);
      void refresh();
    },7000);
    return ()=>clearInterval(timer);
  },[home,unverified,awaitingPlan,refresh]);
  useEffect(()=>{if(opened && modal.current && !modal.current.open)modal.current.showModal()},[opened]);
  useEffect(()=>{
    if(!follow.current||(!turns.length&&!busy))return;
    const frame=requestAnimationFrame(()=>{if(follow.current)bottom.current?.scrollIntoView?.({block:"end"})});
    return ()=>cancelAnimationFrame(frame);
  },[turns,busy,progress,concealed,unverified]);
  const openPlan=useCallback(()=>{setOpened(true);void refresh()},[refresh]);
  useLayoutEffect(()=>{
    if(!onMenuPlan)return;
    onMenuPlan(plan && !unverified && !concealed ? {
      title:planNames[plan.plan], open:openPlan, allowance:<PlanAllowance plan={plan} reserved={reserved}/>
    } : undefined);
    return ()=>onMenuPlan(undefined);
  },[onMenuPlan,plan,unverified,concealed,openPlan,reserved]);
  if(onMenuPlan&&!home&&(!opened||unverified||concealed||!plan))return null;
  if(concealed)return <>{files.chooser}<div role="status" className="m-auto text-sm text-ink-secondary">{t("paidChat.checking")}</div></>;
  if(unverified)return <div className="m-auto max-w-sm p-4 text-center text-sm text-ink-secondary">
    <p role="status">{awaitingPlan
      ? t("paidChat.pending")
      : detail ? t(checkingAccount ? "planUsage.loading" : "planUsage.fetchError") : t("paidChat.verifyFailed")}</p>
    <button type="button" disabled={checkingAccount} onClick={()=>void refresh()} className="mt-3 min-h-11 rounded-full bg-ink px-4 text-app disabled:opacity-50">{t("common.tryAgain")}</button>
  </div>;
  if(!plan&&loading)return <div role="status" className="m-auto text-sm text-ink-secondary">{t(detail ? "planUsage.loading" : "paidChat.opening")}</div>;
  if(!plan)return <>{children}</>;
  const question=text.trim()||files.prompt;
  const settingsModel=lastReply && lastReply.scope===plan.chatScope && lastReply.ends===plan.ends && lastReply.plan===plan.plan ? lastReply.model : undefined;
  const disabled=busy||checkingAccount||!model||plan.ends<=Date.now()||blocked||files.pending||files.denied||!question||text.length>1000||noAllowance;
  function stopReply(){
    const active=pending.current;
    if(!active)return;
    pending.current=null;
    active.controller.abort();
    setProgress("");
    setBusy(false);
    setRetry(true);
    void refresh();
  }
  async function send(confirmRetry=false){
    // Never turn Enter or form submission into a second charge after a lost reply.
    if(confirmRetry!==retry)return;
    if(plan&&Date.now()>=plan.ends){void refresh();return}
    if(disabled||checking.current||unverified||!plan||pending.current||files.capturingNow())return;
    const start=performance.now(),id=randomUuid(),controller=new AbortController();
    const current=()=>pending.current?.id===id;
    let first=0;
    follow.current=true;pending.current={id,controller};focusComposer();warm.current={at:0,key:""};setBusy(true);setError("");
    try{
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(65000)]);
      const envelope={id,model,text:question,stream:true,chatScope:plan.chatScope};
      const history:Array<{question:string;answer:string}>=[];
      const bytes=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v)).length;
      let used=bytes({...envelope,history});
      for(let i=turns.length-1;i>=0;--i){
        const {question,answer}=turns[i],row={question,answer};
        used+=bytes(row)+(history.length?1:0);
        if(used>65536)break;
        history.push(row);
      }
      const body={...envelope,...(history.length?{history:history.reverse()}:{}),...(files.payload?{attachments:files.payload}:{})};
      const res=plan.via==="purchase"?await purchase("draft",body,signal):await serverFetch(api,{
        method:"POST",headers:{"Content-Type":"application/json",...(files.payload?{"x-startupbot-files":"1"}:{})},body:JSON.stringify(body),cache:"no-store",redirect:"error",signal});
      const data=await readPlanReply(res,answer=>{
        if(!current()||(!first&&!answer.trim()))return;
        first ||= Math.max(1,Math.round(performance.now()-start));
        setProgress(answer);
      });
      if(!current())return;
      if(typeof data.reply==="string"&&data.reply.trim()){

        const total=Math.round(performance.now()-start);
        if(home){
          const actual=data.actualModel??data.model??(model!==autoRoute?model:undefined);
          lastReply=plan.chatScope && typeof actual==="string" && actual!==autoRoute && actual.length<=256
            ? {scope:plan.chatScope,ends:plan.ends,plan:plan.plan,model:actual} : undefined;
          const fileNames=files.payload && [...files.payload.documents.map(d=>d.split("\n",1)[0]),
            ...files.payload.images.map((_,i)=>t("paidChat.image",{number:i+1}))];
          setTurns(t=>[...t,{model,fileNames,historyTruncated:history.length<turns.length||data.historyTruncated===true,
            truncated:data.truncated===true,question,answer:data.reply,first:first||total,total}]);
          setRetry(false);setText("");files.clear();
        }
      }
      else if(data.truncated===true){
        setRetry(true);
        setError(t("paidChat.noAnswer"));
      }
      else if(data.settling)setRetry(true);
      else throw Error();
    }catch(reason){
      if(current()){
        if(reason instanceof PlanSizeError) {
          // A size rejection only covers this attempt. An earlier reply can still be unconfirmed.
          setRetry(confirmRetry);
          setError(t("error.plain.tooLarge"));
        } else setRetry(true);
      }
    }
    finally{if(current()){pending.current=null;setBusy(false);setProgress("");void refresh()}}
  }
  const title=planNames[plan.plan];
  const planTitle=t("paidChat.planTitle",{plan:title});
  const badge=<button type="button" data-startupbot-plan={plan.plan} aria-label={detail ? undefined : t("paidChat.planLabel",{plan:title})} aria-haspopup="dialog"
      className={detail?"flex w-full min-w-0 flex-col items-stretch gap-2 rounded-xl border border-hairline bg-card p-4 text-start text-sm [overflow-wrap:anywhere]":"inline-flex min-h-11 md:min-h-8 shrink-0 items-center rounded-full bg-ink/[0.065] px-2.5 text-[13px] font-semibold text-ink hover:bg-ink/10"}
      onClick={openPlan}>
      {detail ? <PlanAllowance plan={plan} reserved={reserved} opensDialog/> : title}
    </button>;
  const waiting = reserved;
  const note = waiting?t("paidChat.reserved"):backup&&depleted&&plan.exhausted?t("paidChat.newWorkspace"):depleted?t("paidChat.exhausted"):"";
  const match=modelMatcher(query);
  const available=new Set(plan.models);
  const groups=new Map<string,string[]>();
  const groupNames:Record<string,string>={openrouter:"OpenRouter",openai:"OpenAI",anthropic:"Anthropic",deepseek:"DeepSeek",google:"Google",qwen:"Qwen","z-ai":"Z.ai","x-ai":"xAI",moonshotai:"Moonshot AI",mistralai:"Mistral AI"};
  const ranked=rankedModels(showModels?[...available].filter(match):[]);
  if(ranked.auto)groups.set("Smart Auto",[autoRoute]);
  if(ranked.top.length)groups.set(t("paidChat.popular"),ranked.top);
  for(const m of ranked.rest){
    const family=m.split("/")[0],label=groupNames[family]??family;
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label)!.push(m);
  }
  const other=showModels?(plan.directory??[]).filter(id=>!available.has(id)&&match(id)):[];
  const welcome=!turns.length&&!busy;
  function startNewChat(){
    if(busy || ((unfinished || turns.length>0) && !window.confirm(t("paidChat.confirmNew"))))return;
    setRetry(false);setText("");setError("");setTurns([]);setProgress("");
    files.clear();showList(false);follow.current=true;input.current?.focus();
  }
  const homeView=<div className="contents"
    onDragOver={e=>{if(e.dataTransfer.types.includes("Files"))e.preventDefault()}}
    onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();files.pasteOrDrop(e.dataTransfer.files)}}}>
    <header className="relative flex min-h-[60px] shrink-0 items-center justify-end gap-2 px-3 ps-14 md:px-5">
      <div className="absolute start-14 hidden md:start-4 md:flex">{languagePicker}</div>
      {agent&&<div className="absolute start-1/2 hidden h-10 -translate-x-1/2 items-center gap-2 rounded-full border border-hairline bg-card ps-1.5 pe-3 text-sm font-medium shadow-sm xl:flex rtl:translate-x-1/2">{agent}</div>}
      <button type="button" className="grid size-9 shrink-0 place-items-center rounded-full hover:bg-ink/5 disabled:opacity-40" aria-label={t("chat.newChatHintButton")} disabled={busy} onClick={startNewChat}><Plus size={19}/></button>
    </header>
    <div ref={scroll} onScroll={e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<90}}
      className={welcome?"flex min-h-0 flex-1 items-end justify-center overflow-hidden":"min-h-0 flex-1 overflow-y-auto px-4"} aria-live="polite">
      {welcome&&<img alt="" width={48} height={48} className="mb-5 size-12" src="/startupbot-icon-192.png"/>}
      <div hidden={welcome} style={chatWidth} className="mx-auto whitespace-pre-wrap break-words text-[16px] leading-7">
        {turns.map((turn,i)=><div key={i+"-"+turn.model+"-"+turn.total} className="mb-8">
          {turn.fileNames?.length ? <ul className="mb-1 text-end text-xs text-ink-secondary">{turn.fileNames.map((name,j)=><li key={j}><bdi>{name}</bdi></li>)}</ul> : null}
          <p className="ms-auto mb-5 w-fit max-w-[85%] rounded-3xl bg-ink/[0.055] px-4 py-2" dir="auto">{turn.question}</p>
          <p dir="auto">{turn.answer}</p>
          {turn.historyTruncated&&<p className="mt-2 text-xs text-ink-secondary">{t("paidChat.contextLimited")}</p>}
          {turn.truncated&&<p className="mt-2 text-xs text-ink-secondary">{t("paidChat.replyLimited")}</p>}
          <AnswerTools {...turn}/>
        </div>)}
        {busy&&<><p className="ms-auto mb-5 w-fit max-w-[85%] rounded-3xl bg-ink/[0.055] px-4 py-2" dir="auto">{question}</p><p dir="auto" className="my-6">{progress||t("paidChat.working")}</p></>}<div ref={bottom}/>
      </div>
    </div>
    <form style={chatWidth}
      onPaste={e=>{if(files.pasteOrDrop(e.clipboardData.files))e.preventDefault()}} className="mx-auto shrink-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))] md:px-6 md:pb-5" onSubmit={e=>{e.preventDefault();void send()}}>
      <div role="status" className="mb-2 text-center text-xs text-ink-secondary empty:hidden">{error||files.notice|| (depleted?note:!model?t("paidChat.chooseRequired"):blocked?t("paidChat.updatingUsage"):"")}{text.length>1000&&<p>{t("paidChat.characterLimit")}</p>}</div>
      {retry&&!busy&&<div className="mb-2 flex items-center justify-center gap-3">
        <p role="alert" className="min-w-0 text-xs text-ink-secondary">{t("paidChat.interrupted")}</p>
        <button type="button" data-composer-retry="" onClick={e=>{if(e.detail<=1)void send(true)}} disabled={disabled}
          className="min-h-11 max-w-[45%] shrink-0 break-words rounded-full bg-ink px-3 text-sm font-medium text-app disabled:opacity-30">{t("paidChat.retry")}</button>
      </div>}
      <div className="flex flex-col gap-1 rounded-[28px] border border-ink/15 bg-card p-2.5 shadow-[0_2px_6px_rgba(0,0,0,0.04),0_10px_34px_rgba(0,0,0,0.055)] transition-[border-color,box-shadow] focus-within:border-ink/30 focus-within:shadow-[0_4px_28px_rgba(0,0,0,0.09)]">
        {files.tray}
        <textarea ref={input} dir="auto" data-composer="" aria-label={t("paidChat.messageKen")} placeholder={t("paidChat.askAnything")} rows={1} readOnly={busy} aria-invalid={text.length>1000} value={busy?"":text} onFocus={()=>{setEditing(true);if(!showModels)prepare(model)}} onBlur={()=>setEditing(false)} onChange={e=>{lastEdit.current=Date.now();setText(e.target.value);if(e.target.value)prepare(model)}} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();if(!e.repeat)void send()}}} className="block max-h-[min(30dvh,220px)] min-h-11 w-full min-w-0 resize-none overflow-y-auto border-0 bg-transparent px-3 py-2 text-[16px] leading-6 text-ink outline-none placeholder:text-ink-tertiary focus:outline-none"/>
        <div className="relative flex items-center justify-between gap-1">
          {files.buttons}
      <div className="min-w-0 flex-1" ref={picker}>
        <button type="button" ref={trigger} data-guest-model={model} aria-haspopup="menu" aria-expanded={showModels} disabled={busy}
          onClick={()=>showList(v=>!v)} onKeyDown={e=>{if(e.key==="ArrowDown"){e.preventDefault();showList(true)}}}
          className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full bg-ink/[0.045] px-3 text-[13px] font-medium text-ink transition-colors hover:bg-ink/10 aria-expanded:bg-ink/10 focus-visible:outline-2 md:min-h-9">
          {model==="openrouter/auto"&&<Sparkles size={16} aria-hidden/>}<bdi className="truncate" dir="ltr">{model?modelLabel(model):t("paidChat.chooseModel")}</bdi><ChevronDown size={12} className="shrink-0" aria-hidden/>
        </button>
        {showModels&&welcome&&<div aria-hidden className="fixed inset-0 z-40 bg-black/15 backdrop-blur-[3px]" onPointerDown={e=>{e.preventDefault();showList(false);trigger.current?.focus()}}/>}
        {showModels&&<div className={(welcome?"fixed left-[calc(50%+var(--rail-beside,0px)/2)] top-1/2 -translate-x-1/2 -translate-y-1/2 max-h-[min(72dvh,388px)]":"absolute start-0 bottom-full mb-2 max-h-[min(60dvh,388px)]")+" z-50 flex w-[min(calc(100vw-48px-var(--rail-beside,0px)),288px)] flex-col overflow-hidden rounded-2xl border border-hairline bg-card shadow-[0_6px_28px_rgba(0,0,0,.13)]"}
          onKeyDown={e=>{
            if(e.target instanceof HTMLInputElement){
              if(e.key==="Enter"){e.preventDefault();if(!e.nativeEvent.isComposing&&query.trim())e.currentTarget.querySelector<HTMLButtonElement>('[role=menuitemradio]')?.click();return}
              if(e.key!=="ArrowDown"&&e.key!=="ArrowUp")return;
            }
            if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key))return;
            e.preventDefault();
            const rows=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]'));
            const i=rows.indexOf(document.activeElement as HTMLButtonElement),n=rows.length;
            rows[e.key==="Home"?0:e.key==="End"||i<0&&e.key==="ArrowUp"?n-1:(n+i+(e.key==="ArrowDown"?1:-1))%n]?.focus();
          }}>
          <div className="relative flex shrink-0 items-center gap-1 border-b border-hairline p-1.5"><Search size={15} className="absolute start-4 top-1/2 -translate-y-1/2 text-ink-secondary" aria-hidden/>
            <input type="search" value={query} onChange={e=>filter(e.target.value)} aria-label={t("paidChat.findModels")} placeholder={modelSearchHint(plan.models,activeLocale(),t("paidChat.searchProvider"))} className="min-w-0 flex-1 rounded-[10px] bg-ink/5 py-1.5 ps-8 pe-1.5 text-base md:text-[13px] md:leading-5 touch:text-base focus:outline-none focus:ring-1 focus:ring-ink/30"/>
            <button type="button" aria-label={t("paidChat.closePicker")} className="grid size-8 touch:size-11 shrink-0 place-items-center rounded-xl text-ink-secondary hover:bg-ink/5" onClick={()=>{showList(false);trigger.current?.focus()}}><X size={17}/></button>
          </div>
          <div role="menu" aria-label={t("mobileChat.commercialModel")} className="min-h-0 overflow-y-auto overscroll-contain p-1.5" key={query}>
          {Array.from(groups,([family,options])=><div role="group" key={family} aria-label={family}>
          {family!=="Smart Auto"&&<p className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-semibold text-ink-secondary">{family}</p>}
          {options.map(m=><button type="button" role="menuitemradio" aria-checked={model===m} key={m}
            className="flex min-h-8 touch:min-h-11 w-full items-center justify-between gap-1.5 rounded-[9px] px-2.5 py-1 text-start text-[13px] leading-5 text-ink hover:bg-ink/5 focus-visible:bg-ink/5 aria-checked:bg-ink/[0.055]"
            onClick={()=>{prepare(m);setModel(m);showList(false);setError("");focusComposer()}}>
            {m==="openrouter/auto"?<span className="flex items-center gap-2"><Sparkles size={15} aria-hidden/><bdi dir="ltr" className="font-medium">Smart Auto</bdi><span dir="ltr" className="text-[11px] text-ink-secondary">OpenRouter<span className="sr-only"> Auto Router</span></span></span>:<bdi dir="ltr" className="min-w-0 break-words">{modelLabel(m)}</bdi>}{model===m&&<Check size={16} aria-hidden/>}
          </button>)}</div>)}
          {other.length>0&&<div className="border-t border-hairline px-3 py-2 text-xs text-ink-secondary">
            <p className="mb-2 font-semibold">{t("paidChat.unavailable")}</p>
            {other.map(id=><div key={id} className="break-words py-2" dir="ltr">{id}</div>)}</div>}
          {!groups.size&&!other.length&&<p className="p-4 text-sm text-ink-secondary">{t("paidChat.noModels")}</p>}</div>
          {plan.via==="app" && !query.trim() && <a href={otherSource?"/":"/connect"} target="_blank" rel="noopener noreferrer"
            className="flex min-h-9 touch:min-h-11 shrink-0 items-center gap-2 border-t border-hairline px-4 text-xs font-medium hover:bg-ink/5">
            <ArrowLeftRight size={14}/>{otherSource?t("paidChat.useApi"):t("paidChat.connectApi")}</a>}
        </div>}
      </div>
        {text.length>=850&&!busy&&<output className="text-xs tabular-nums text-ink-secondary">{text.length}/1000</output>}
        {busy?<button type="button" key="stop" data-composer-stop="slot" onClick={e=>{if(e.detail<=1)stopReply()}} aria-label={t("chat.stopTurn")} title={t("chat.stop")}
          className="grid size-11 md:size-10 shrink-0 place-items-center rounded-full bg-ink text-app"><Square size={14} fill="currentColor"/></button>:
        <button key="send" type="submit" className="grid size-11 md:size-10 shrink-0 place-items-center rounded-full bg-ink text-app transition-opacity disabled:opacity-30" data-composer-send="" aria-label={t("chat.send")} onPointerEnter={()=>{if(text.trim())prepare(model)}} disabled={disabled||retry}><ArrowUp size={19}/></button>}</div>
      </div>
    </form>
    {welcome&&<div className="min-h-0 flex-[1.12] max-[550px]:flex-[1.35] [@media(max-height:450px)]:hidden" aria-hidden/>}
  </div>;
  return <>
    {home?files.chooser:null}
    {home?homeView:onMenuPlan?null:badge}
    {opened&&createPortal(<dialog ref={modal} onKeyDown={event=>event.stopPropagation()} onClose={()=>setOpened(false)} aria-label={planTitle} className="m-auto max-h-[90dvh] w-[min(94vw,460px)] overflow-auto rounded-3xl border border-hairline bg-app p-5 text-start text-ink shadow-xl backdrop:bg-black/40">
      <div className="flex items-center justify-between"><h2 className="text-xl font-semibold">{planTitle}</h2>
      <button type="button" className="size-11 md:size-9 rounded-full text-xl hover:bg-ink/10" onClick={()=>modal.current?.close()} aria-label={t("common.close")}>×</button></div>
      <div className="break-all text-sm text-ink-secondary">{plan.email}</div>
      <div className="mt-5"><PlanAllowance plan={plan} reserved={reserved} showTitle={false}/></div>
      <BrowserPlanLinks />
      {settingsModel&&<div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3 text-sm">
        <span className="text-ink-secondary">{t("paidChat.lastModel")}</span>
        <bdi dir="ltr" className="break-all font-medium">{modelLabel(settingsModel)}</bdi></div>}
      {home&&eligible&&otherSource&&<label className="mt-4 flex min-h-11 cursor-pointer items-start gap-2 border-t border-hairline pt-3 text-sm">
        <input type="checkbox" className="mt-1 size-4 shrink-0" checked={backup===otherSource}
          onChange={e=>setBackup(e.currentTarget.checked?otherSource:undefined)}/>
        <span className="min-w-0">{t("paidChat.fallback")}
          <bdi className="mt-1 block break-all text-xs text-ink-secondary">{otherSource.split(" · ")[0]}</bdi>
          <span className="mt-1 block text-xs text-ink-secondary">{t("paidChat.fallbackHint")}</span></span>
      </label>}
      {note&&<p className="mt-2 text-xs text-ink-secondary">{note}</p>}
      {!home&&<a href="/?chat=startupbot" target="_blank" rel="noopener noreferrer" className="mt-5 flex min-h-11 items-center justify-center rounded-full bg-ink px-4 text-sm font-medium text-app">{t("paidChat.chatWith",{plan:title})}</a>}
      {plan.receiptReview&&<p className="mt-2 text-sm text-ink-secondary">{t("paidChat.usageReview")}</p>}
    </dialog>,document.body)}
  </>;
}
