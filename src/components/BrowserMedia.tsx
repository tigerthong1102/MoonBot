import { ActionIcon } from "@/components/ActionIcon";
import { Select } from "./Select";
import { useRef, useEffect, useState, useSyncExternalStore } from "react";
import {createPortal} from "react-dom";
import {useStoreSelector} from "@/state/store-select";
import {ConnectModel} from "./BrowserAccount";
import providersList from "../../shared/browser-providers.json";
import { Image, Video, X } from "lucide-react";
import catalog from "../../shared/browser-media.json";
import { t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { SettingsFoldRow,SettingsRows,SETTINGS_INPUT } from "./SettingsPrimitives";

type Kind = "image" | "video";
type Choice = (typeof catalog)[number];
type State = {busy?:boolean;src?:string;failure?:boolean;job?:string;choice?:Choice;ended?:boolean};

// Remounting Settings must never start another order. Keep at most one result
// of each type in this tab. Changing credentials or session reloads the app.
function task(){
  let state:State={};
  const listeners=new Set<()=>void>();
  const update=(next:State)=>{
    if(state.src?.startsWith("blob:") && state.src!==next.src)URL.revokeObjectURL(state.src);
    state=next;
    listeners.forEach(fn=>fn());
  };
  return {
    subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn);};},
    read:()=>state,
    clear:()=>{if(!state.busy)update({});},
    run:async(choice:Choice,prompt:string,resume?:string)=>{
      if(state.busy)return;
      let job=resume;
      update({busy:true,choice,job});
      try{
        for(let poll=0;poll<90;poll++){
          const r=await serverFetch("/api/web/media",{method:"POST",headers:{"content-type":"application/json"},
            body:JSON.stringify({provider:choice.id,type:choice.type,model:choice.model,...(job?{job}:{prompt,confirmed:true})})});
          if(!r.ok){
            if(r.status===422){update({ended:true,choice});return;}
            throw Error();
          }
          if(r.status===202){
            const accepted=await r.json();
            if(!accepted.job||choice.type!=="video")throw Error();
            job=accepted.job;
            update({busy:true,choice,job});
            await new Promise(resolve=>setTimeout(resolve,7000));
            continue;
          }
          const src=choice.type==="video"?URL.createObjectURL(await r.blob()):(await r.json()).src;
          if(!src)throw Error();
          update({src,choice});
          return;
        }
      }catch{ /* Never resubmit an unconfirmed order. */ }
      update({failure:true,choice,job});
    },
  };
}
const tasks={image:task(),video:task()};
function MediaRow({type,providers,connect,draft,applyImage}:{applyImage?:(file:File)=>void;draft?:string;type:Kind;providers:string[];connect:(id:string)=>void}){
  const current=tasks[type];
  const result=useSyncExternalStore(current.subscribe,current.read);
  const choices=catalog.filter(m=>m.type===type);
  const [open,toggle]=useState(false);
  const [model,choose]=useState("");
  const [prompt,describe]=useState(draft??"");
  const [confirm,approve]=useState(false);
  const selected=result.choice??choices.find(m=>m.model===model)??choices.find(m=>providers.includes(m.id))??choices[0]!;
  const connected=providers.includes(selected.id);
  const title=t(type==="image"?"settings.ai.images":"settings.ai.videos");
  const contents=(
      <div className="grid min-w-0 gap-3 px-4 pb-4 text-sm">
        <Select native size="lg" className="w-full max-w-full" aria-label={title}
          disabled={!!result.choice} value={selected.model} onChange={e=>{choose(e.target.value);approve(false);}}>
          {choices.map(m=><option key={m.model} value={m.model}>{m.name} · {m.model}</option>)}
        </Select>
        {type==="video" && <p>5 s · 720p · 16∶9</p>}
        {!connected?<div><button type="button" className="ui-button" data-connect-media="" onClick={()=>connect(selected.id)}>{t("onboarding.meet.connectNamed",{name:selected.name})}</button></div>:
        !result.choice?<form className="grid min-w-0 gap-3" onSubmit={e=>{
          e.preventDefault();
          if(!confirm||!prompt.trim())return;
          approve(false);
          void current.run(selected,prompt.trim());
        }}>
          <textarea aria-label={title} placeholder={type==="image"?t("browserMedia.image"):t("browserMedia.video")}
            className={SETTINGS_INPUT+" min-h-24 py-2 max-sm:text-base"} maxLength={4000} required value={prompt}
            onChange={e=>{describe(e.target.value);approve(false);}}/>
          <label className="flex items-start gap-2 leading-5"><input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={confirm} onChange={e=>approve(e.target.checked)}/>
            <span>{t("browserMedia.consent",{provider:selected.name})}
            {type==="video"&&selected.id==="gemini"&&<> {t("browserMedia.google")}</>}</span></label>
          <button type="submit" className="ui-button min-h-11!" disabled={!confirm||!prompt.trim()}>{type==="image"?t("browserMedia.generateImage"):t("browserMedia.generateVideo")}</button>
        </form>:null}
        {result.busy && <p role="status">{t("browserMedia.working")}</p>}
        {result.failure && <p role="alert">{t("browserMedia.unknown")}</p>}
        {result.ended && <p role="alert">{t("browserMedia.ended")}</p>}
        {result.src && <>
          {type==="image"?<img className="max-h-80 max-w-full rounded-lg object-contain" alt={title} src={result.src}/>:
            <video className="max-h-80 max-w-full rounded-lg" controls playsInline src={result.src}/>}
          {type==="image" && applyImage && <button type="button" className="ui-button" onClick={()=>{
            const [header,base64]=result.src!.split(",");
            const content=Uint8Array.from(atob(base64!),c=>c.charCodeAt(0));
            applyImage(new File([content],"avatar",{type:header!.slice(5).split(";")[0]}));
          }}>{t("botIdentity.avatar")} · {t("common.save")}</button>}
          <a className="ui-button min-h-11!" download={"StartupBot."+(type==="video"?"mp4":result.src.split(";")[0]?.slice(11))} href={result.src} title={t("attach.download")}><ActionIcon label={t("attach.download")} name="Download" /></a>
          <p className="text-ink-secondary">{t("browserMedia.save")}</p>
        </>}
        {!result.busy&&result.job&&result.choice&&<button type="button" className="ui-button" onClick={()=>void current.run(selected,"",result.job)}>{t("browserMedia.status")}</button>}
        {!result.busy&&result.choice&&<button type="button" className="settings-quiet" onClick={()=>{current.clear();approve(false);}}>{t("browserMedia.clear")}</button>}
      </div>
  );
  if(draft!==undefined)return <div data-media={type}>{contents}</div>;
  return <div data-settings-block={type+"s"} data-media={type} className="min-w-0">
    <SettingsFoldRow id={"web-"+type} title={title} value={result.busy?"…":selected.name} open={open}
      leading={type==="image"?<Image size={17}/>:<Video size={17}/>} onToggle={()=>toggle(!open)}>
      {contents}
    </SettingsFoldRow>
  </div>;
}
export function BrowserMedia({providers,connect}:{providers:string[];connect:(id:string)=>void}){
  return <SettingsRows icons>
    <MediaRow type="image" providers={providers} connect={connect}/>
    <MediaRow type="video" providers={providers} connect={connect}/>
  </SettingsRows>;
}


// The composer and Settings share one order state. Closing a dialog and
// opening it again cannot place a second order or lose a pending result.
export function BrowserMediaDialog({type,draft,close,applyImage}:{applyImage?:(file:File)=>void;type:Kind;draft:string;close:()=>void}){
  const instances=useStoreSelector(s=>s.instances);
  const ref=useRef<HTMLDialogElement>(null);
  const [provider,connect]=useState("");
  const choice=providersList.find(p=>p.id===provider);
  const title=type==="image"?t("browserMedia.generateImage"):t("browserMedia.generateVideo");
  useEffect(()=>{
    const el=ref.current!;
    el.showModal();
    el.querySelector("textarea")?.focus();
    return ()=>el.close();
  },[]);
  return createPortal(<dialog ref={ref} data-chat-media={type} aria-label={title}
    onCancel={e=>{e.preventDefault();close();}}
    onKeyDown={e=>e.stopPropagation()}
    className="fixed inset-0 m-auto max-h-[88dvh] w-[min(490px,94vw)] overflow-y-auto rounded-2xl bg-menu text-ink shadow-2xl backdrop:bg-black/40">
    <div className="flex items-center gap-2 px-4 py-3">
      {type==="image"?<Image size={19}/>:<Video size={19}/>}
      <h2 className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
      <button type="button" aria-label={t("common.close")} className="flex size-11 items-center justify-center rounded-full hover:bg-menu-hover" onClick={close}><X size={17}/></button>
    </div>
    <div hidden={!!choice}><MediaRow type={type} providers={instances.map(i=>i.instanceId)} draft={draft} applyImage={applyImage} connect={connect}/></div>
    {choice && <div className="px-4 pb-4 text-sm">
      <ConnectModel key={choice.id} choice={choice} manage="add" cancel={()=>connect("")} beforeOpen={id=>{
        try{localStorage.setItem("startupbot.web.session",id);}catch{/* Storage is optional. */}
        location.replace("/");
      }}/>
    </div>}
  </dialog>,document.body);
}
