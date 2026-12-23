import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GraduationCap, X } from "lucide-react";
import { api, ApiError } from "@/state/api";
import { isolateLtr, t } from "@/lib/i18n";
import reserved from "../../shared/browser-reserved-commands.json";
import { holdsCredential, redactSecretsInText } from "../../shared/redact";

type Example = {role:string;kind:string;text?:string};
export function BrowserTeach({initial,bot,messages,close}:{
  initial:string;bot?:{id:string;name:string};messages:Example[];close:()=>void;
}){
  const modal=useRef<HTMLDialogElement>(null);
  const [name,setName]=useState("");
  const [description,describe]=useState("");
  const [instructions,write]=useState(initial);
  const [state,set]=useState<"draft"|"created"|"enabled">("draft");
  const [busy,wait]=useState(false);
  const [error,fail]=useState<"skills.teach.conflict"|"skillBurger.saveFailed"|"">("");
  const [examples]=useState(()=>messages.filter(m=>(m.role==="user" || m.role==="bot") && m.kind==="text" && m.text?.trim()).slice(-8).reverse());
  const title=t("composer.teachTask");
  useEffect(()=>{
    const node=modal.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  const secret=[name,description,instructions].some(s=>holdsCredential(s) || redactSecretsInText(s)!==s);
  const valid=/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) && !reserved.includes(name);
  const allowed=valid && description.trim().replace(/^["']|["']$/g,"") && instructions.trim() && instructions.length<=24000 && !secret;
  async function submit(){
    if(busy || !allowed || state==="enabled") return;
    wait(true);fail("");
    try{
      if(state==="draft"){
        await api("/api/workspace-skills/create",{method:"POST",body:JSON.stringify({name,description:description.trim(),instructions:instructions.trim()})});
        set("created");
      }else if(bot){
        const result=await api<{skill:{enabled:boolean}}>("/api/workspace-skills/item/"+name,{
          method:"PATCH",body:JSON.stringify({botToggle:{botId:bot.id,enabled:true},webReviewedInstructions:instructions.trim(),webReviewedDescription:description.trim()})
        });
        if(!result.skill?.enabled)throw Error();
        set("enabled");
      }
    }catch(e){
      fail(e instanceof ApiError && e.status===409 ? "skills.teach.conflict" : "skillBurger.saveFailed");
    }finally{wait(false);}
  }
  const input="mt-1 min-h-11 w-full rounded-lg border border-current/20 bg-transparent p-2 text-base";
  return createPortal(<dialog ref={modal} aria-label={title} data-browser-teach=""
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();if(!busy)close();}}
    className="fixed inset-0 m-auto max-h-[88dvh] w-[min(510px,94vw)] overflow-y-auto rounded-2xl bg-menu text-ink shadow-2xl backdrop:bg-black/30">
    <div className="flex items-center gap-2 px-4 py-2">
      <GraduationCap size={20}/><h2 className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
      <button type="button" aria-label={t("common.close")} disabled={busy} onClick={close} className="flex size-11 items-center justify-center"><X size={18}/></button>
    </div>
    <div className="grid min-w-0 gap-3 px-5 pb-5 text-sm">
      {state==="draft"?<>
        <p className="text-ink-secondary">{t("skills.teach.intro")}</p>
        <label>{t("skills.write.name")}
          <input dir="ltr" className={input} data-skill-command="" maxLength={64} value={name} autoCapitalize="none" autoCorrect="off" disabled={busy}
            onChange={e=>{setName(e.target.value.trim().replace(/^\//,"").toLowerCase());fail("");}}/>
        </label>
        {!valid&&name&&<p role="alert">{t("skills.teach.invalid")}</p>}
        <label>{t("skills.write.description")}
          <input className={input} data-skill-description="" maxLength={500} value={description} disabled={busy} onChange={e=>describe(e.target.value)}/></label>
        {examples.length>0&&<details><summary className="cursor-pointer py-2">{t("skills.teach.excerpt")}</summary>
          <div className="max-h-44 overflow-auto">{examples.map((e,i)=>
            <button key={i} type="button" data-skill-sample="" className="block min-h-11 w-full rounded-lg px-2 py-1 text-start hover:bg-menu-hover" disabled={busy}
              onClick={()=>write(s=>[s,e.text].filter(Boolean).join("\n\n"))}>
              <span className="line-clamp-2 wrap-anywhere" dir="auto">{e.text}</span>
            </button>)}</div></details>}
        <label>{t("skills.write.instructions")}
          <textarea className={input} data-skill-instructions="" rows={5} value={instructions} dir="auto" disabled={busy} onChange={e=>write(e.target.value)}/></label>
        <p className={secret || instructions.length>24000?"text-danger":"text-ink-secondary"}>
          {secret ? t("skills.teach.credentials") : instructions.length>24000
            ? t("usageMeter.amount.characters",{used:instructions.length,max:24000})
            : t("skills.teach.review")}
        </p>
      </>:<p role="status" className="wrap-anywhere">
        {state==="enabled" ? t("skills.write.saved",{name:isolateLtr(name)})
          : <>{t("skills.teach.saved")} <bdi dir="ltr">/{name}</bdi></>}
      </p>}
      {error&&<p role="alert" className="text-danger">{t(error)}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="min-h-11 px-3" disabled={busy} onClick={close}>{state==="draft"?t("common.cancel"):t("common.close")}</button>
        {(state==="draft"||state==="created"&&bot)&&<button type="button" className="ui-button ui-button-lg ui-button-primary max-w-full whitespace-normal! wrap-anywhere" style={{minHeight:44}}
          disabled={busy||!allowed} data-skill-save={state} onClick={()=>void submit()}>{state==="draft"?t("personalInbox.saveSkill"):t("skills.teach.enable",{bot:bot?.name ?? ""})}</button>}
      </div>
    </div>
  </dialog>,document.body);
}
