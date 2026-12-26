import {useEffect,useRef,useState} from "react";
import {api,ApiError} from "@/state/api";
import {useStoreRef} from "@/state/store-ref";
import {t} from "@/lib/i18n";
import {loadThroughMessage} from "@/lib/focus-message";
import {Switch} from "./SettingsPrimitives";
type Card={id:string;device:string;bot:string;thread:string;message:string;title:string;rev:number;doc:string;manifest:string;visibility:"owner"|"public";state:"pending"|"reviewing"};
const prefix="/api/local/page-publication-review";
function OpenPage({card}:{card:Card}){
  const store=useStoreRef(),[failed,setFailed]=useState(false),life=useRef<AbortController|null>(null);
  useEffect(()=>{const c=new AbortController();life.current=c;return()=>c.abort();},[card.id,card.doc,card.manifest]);
  async function open(){
    const c=life.current;if(!c||c.signal.aborted)return;
    const verify=async()=>{const v=await api<Card>(prefix+"/requests/"+encodeURIComponent(card.id),{signal:c.signal,background:true});return !c.signal.aborted&&v.id===card.id&&v.device===card.device&&v.bot===card.bot&&v.thread===card.thread&&v.message===card.message&&v.rev===card.rev&&v.doc===card.doc&&v.manifest===card.manifest&&v.visibility===card.visibility;};
    try{if(!await verify())throw Error();const s=store.state(),bot=s.bots.find(b=>b.id===card.bot&&b.threadId===card.thread);if(!bot)throw Error();
      await loadThroughMessage(bot,card.message,s.transcriptGeneration[card.thread]??0,store.dispatch,c.signal);if(!await verify())throw Error();
      const current=store.state().bots.find(b=>b.id===card.bot&&b.threadId===card.thread),row=current?.messages.find(r=>r.id===card.message);
      if(!current||!row||row.role!=="bot"||row.kind!=="app"||row.app?.doc!==card.doc||row.app?.rev!==card.rev||c.signal.aborted)throw Error();
      store.dispatch({type:"toggleSettings",open:false});store.dispatch({type:"select",id:card.bot});store.dispatch({type:"showChat"});store.dispatch({type:"focusMessage",threadId:card.thread,messageId:card.message});
    }catch{if(!c.signal.aborted)setFailed(true);}
  }
  return <><button type="button" className="settings-quiet" onClick={()=>void open()}>{t("pageReview.open")}</button>{failed&&<span role="status">{t("pageReview.unavailable")}</span>}</>;
}
export function PhonePageReview({device,publishing=false}:{device:string;publishing?:boolean}){
  const [enabled,setEnabled]=useState<boolean>(),[connected,setConnected]=useState(false),[cards,setCards]=useState<Card[]|null>(null),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[done,setDone]=useState<Card|null>(null);
  const [preview,setPreview]=useState<{id:string;manifest:string;html:string}|null>(null),[result,setResult]=useState<string|null>(null),[scopeEpoch,setScopeEpoch]=useState(0);
  const life=useRef<AbortController|null>(null),previewGeneration=useRef(0),base=publishing?"/api/local/private-page-publication":prefix,path=base+"/devices/"+encodeURIComponent(device);
  useEffect(()=>{
    if(!publishing)return;
    const clear=()=>{previewGeneration.current++;life.current?.abort();setPreview(null);setCards(null);setDone(null);setResult(null);setScopeEpoch(n=>n+1);};
    const off=window.ogb?.onPageReviewInvalidated?.(clear),workspace=window.ogb?.workspaces?.onChanged?.(clear);
    const onHide=()=>{if(document.hidden){previewGeneration.current++;setPreview(null);}};
    document.addEventListener("visibilitychange",onHide);
    return()=>{off?.();workspace?.();document.removeEventListener("visibilitychange",onHide);};
  },[publishing]);
  useEffect(()=>{const c=new AbortController();life.current=c;setEnabled(undefined);setBusy(false);setCards(null);setFailed(false);setDone(null);setPreview(null);setResult(null);
    void api<{enabled:boolean;connected:boolean}>(path,{signal:c.signal,background:true}).then(x=>{if(!c.signal.aborted){setEnabled(x.enabled);setConnected(x.connected);}}).catch(e=>{if(!c.signal.aborted&&!(e instanceof ApiError&&e.status===404))setFailed(true);});return()=>c.abort();
  },[path,scopeEpoch]);
  async function action(job:(signal:AbortSignal)=>Promise<void>){const c=life.current;if(busy||!c||c.signal.aborted)return;setBusy(true);setFailed(false);try{await job(c.signal);}catch{if(!c.signal.aborted)setFailed(true);}finally{if(!c.signal.aborted)setBusy(false);}}
  const refresh=async(signal:AbortSignal)=>{const list=await api<{requests:Card[]}>(base,{signal,background:true});if(!signal.aborted)setCards(list.requests.filter(c=>c.device===device));};
  if(enabled===undefined)return null;
  return <section className="space-y-2 text-[13px]">
    <div className="flex items-center justify-between gap-3"><span>{t(publishing?"privatePublish.grant":"pageReview.grant")}</span><Switch checked={enabled} disabled={busy||(!connected&&!enabled)} aria-label={t(publishing?"privatePublish.grant":"pageReview.grant")} onClick={()=>void action(async signal=>{
      const x=await api<{enabled:boolean}>(path,{method:"POST",signal,body:JSON.stringify({enabled:!enabled})});if(!signal.aborted){setEnabled(x.enabled);setCards(null);setDone(null);setPreview(null);setResult(null);}
    })}/></div>
    {enabled&&<button type="button" className="settings-quiet" disabled={busy} onClick={()=>void action(refresh)}>{t(publishing?"privatePublish.queue":"pageReview.queue")}</button>}
    {cards?.length===0&&!done&&<p role="status">{t("pageReview.none")}</p>}
    {cards?.map(c=><div key={c.id} className="rounded-lg border p-2"><div className="font-medium">{c.title}</div><div>{t("pageReview.version",{n:c.rev})} · {t(c.visibility==="owner"?"pageReview.owner":"pageReview.public")}</div>
      {publishing?<><button type="button" className="settings-quiet" disabled={busy||c.state!=="pending"} onClick={()=>void action(async signal=>{
        const generation=++previewGeneration.current;setPreview(null);
        const p=await api<Card&{html:string}>(base+"/requests/"+encodeURIComponent(c.id)+"/preview",{signal,background:true});
        if(!signal.aborted&&!document.hidden&&generation===previewGeneration.current&&p.id===c.id&&p.manifest===c.manifest&&p.doc===c.doc&&p.rev===c.rev&&p.visibility==="owner"&&typeof p.html==="string"&&p.html.length<=1_048_576)setPreview({id:p.id,manifest:p.manifest,html:p.html});
      })}>{t("privatePublish.preview")}</button>
      {preview?.id===c.id&&preview.manifest===c.manifest&&<div><p>{t("privatePublish.previewNote")}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all select-text" dir="auto">{preview.html}</pre></div>}</>:<OpenPage card={c}/>}
      <button type="button" className="settings-quiet" disabled={busy||c.state!=="pending"||(publishing&&!(preview?.id===c.id&&preview.manifest===c.manifest))} onClick={()=>void action(async signal=>{
        const x=await api<{state:string}>(base+"/requests/"+encodeURIComponent(c.id)+(publishing?"/publish":"/review"),{method:"POST",signal,body:"{}"});if(!signal.aborted){setDone(x.state==="reviewed"?c:null);if(publishing)setResult(x.state);setPreview(null);await refresh(signal);}
      })}>{t(publishing?"privatePublish.publish":"pageReview.mark")}</button></div>)}
    {result&&publishing&&<p role="status">{t(result==="published"?"privatePublish.published":result==="uncertain"?"privatePublish.uncertain":"pageReview.unavailable")}</p>}
    {done&&<p role="status">{t("pageReview.reviewed")} <OpenPage card={done}/></p>}
    {failed&&<p role="status">{t("pageReview.unavailable")}</p>}
  </section>;
}
