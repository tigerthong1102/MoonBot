import { ActionIcon } from "@/components/ActionIcon";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import setupVi from "@/assets/retail/printer-setup-vi.png";
import setupEn from "@/assets/retail/printer-setup-en.png";
import { ZaloOaPilot } from "./ZaloOaPilot";
import { t } from "@/lib/i18n";
import { businessRequest } from "@/lib/business-client";
import { serverFetch } from "@/lib/relay-server";
import { request, type Input, type ZaloAttention } from "@/lib/zalo-shop-client";

type Session = { binding:string; account:string };
type Store = { review:(focus:{id:string;thread:string})=>void; available: (enabled:boolean)=>void; command:(text:string)=>boolean };
type StoreUI = { installZaloShop(options:{
  printerGuide:{vi:string;en:string};
  openOa?:()=>void;
  cancelIntent?:()=>void;
  el:(id:string)=>HTMLElement|null; owner:()=>string;
  api:(path:string, body:Input, signal:AbortSignal)=>Promise<Response>;
}):Store };

async function resources() {
  const bundle="/zalo/zalo-shop-ui.js";
  const [ui, sheet] = await Promise.all([
    import(/* @vite-ignore */ bundle) as Promise<StoreUI>,
    serverFetch("/zalo/panel.css",{redirect:"error",credentials:"omit"}),
  ]);
  if (!sheet.ok || !sheet.headers.get("content-type")?.startsWith("text/css")) throw Error("unavailable");
  return {ui,css:await sheet.text()};
}

export default function ZaloShopPanel({web, intent, review, close}: {web:boolean; intent:string; review?:ZaloAttention; close:()=>void}) {
  const host=useRef<HTMLDivElement>(null);
  const [oa,showOa]=useState(false);
  const [failed,fail]=useState(false);
  const end=useRef(close);
  end.current=close;
  useEffect(()=>{
    const parent=host.current!;
    const root=parent.shadowRoot ?? parent.attachShadow({mode:"open"});
    const lifetime=new AbortController();
    const {signal}=lifetime;
    let store:Store|undefined;
    let bindingAtOpen:string|undefined;
    const clear=()=>{
      lifetime.abort();
      store?.available(false);
      root.replaceChildren();
    };
    const closeChanged=()=>{
      if(signal.aborted)return;
      clear();
      end.current();
    };
    const unsubscribe=web?undefined:window.ogb?.personalAccount?.onChange?.(closeChanged);
    let epoch=0;
    const recheck=async()=>{
      const run=++epoch;
      if (document.hidden) showOa(false);
      parent.inert=true;
      parent.style.visibility="hidden";
      if(document.hidden || signal.aborted)return;
      try {
        const response=await request(web,{action:"identity"},signal);
        const identity=response.ok?await response.json() as Session:null;
        if(signal.aborted || run!==epoch)return;
        if(!identity?.binding || !bindingAtOpen || identity.binding!==bindingAtOpen)return closeChanged();
        parent.inert=false;
        parent.style.visibility="";
      } catch {if(run===epoch)closeChanged();}
    };
    const start=async()=>{
      const [initial,{ui,css}]=await Promise.all([request(web,{action:"identity"},signal),resources()]);
      if (!initial.ok) throw Error("sign-in");
      const {binding,account}=await initial.json() as Session;
      if (signal.aborted) return;
      if (!account || !binding || (review && review.binding!==binding)) throw Error("unavailable");
      bindingAtOpen=binding;
      document.addEventListener("visibilitychange",recheck,{signal});
      window.addEventListener("pageshow",recheck,{signal});
      if(document.hidden)void recheck();
      const style=document.createElement("style");style.textContent=css;
      const dialog=document.createElement("dialog");
      dialog.id="zaloPanel";dialog.setAttribute("aria-labelledby","zaloTitle");
      dialog.innerHTML='<div id="zaloBar"><div class="controls"><h2 id="zaloTitle"></h2><button type="button" class="ui-button" id="zaloClose"></button></div><div id="zaloNotice" role="status"></div></div><div id="zaloContent"></div>';
      const launch=document.createElement("button");launch.id="zaloShop";
      const el=(id:string)=>id==="zaloShop"?launch:root.getElementById(id);
      root.replaceChildren(style,dialog);
      dialog.addEventListener("close",()=>end.current(),{signal});
      const openOa=!web && ["localhost","127.0.0.1","[::1]"].includes(location.hostname) ? ()=>showOa(true) : undefined;
      store=ui.installZaloShop({el,openOa,cancelIntent:()=>end.current(),printerGuide:{vi:setupVi,en:setupEn},owner:()=>account,api:async(path,body,task)=>{
        if(path!=="zalo-shop")throw Error("invalid");
        const active=task?AbortSignal.any([task,signal]):signal;
        if(body.action==="posPrint" || body.action==="posMode"){
          const business=await businessRequest<Session>(web,"identity",{},active);
          if(!business.binding || business.account!==account){closeChanged();throw Error("account_changed");}
          if(body.consent!==true)throw Error("unconfirmed");
          const operation=body.action==="posPrint"?{order:body.order}:{automatic:body.automatic,showInZalo:body.showInZalo};
          await businessRequest(web,body.action,{binding:business.binding,slot:body.slot,thread:body.thread,
            ...operation,authority:body.authority,revision:body.revision,consent:true},active);
          body={action:"sync",slot:body.slot,thread:body.thread,changePage:true,ticketPage:body.ticketPage};
        }
        const response=await request(web,{...body,binding},active);
        if(!response.ok){
          const code=(await response.json().catch(()=>null))?.error?.code;
          if(response.status===401 || code==="account_changed")closeChanged();
          throw Object.assign(Error("request"),{code});
        }
        return response;
      }});
      store.available(true);
      if(review && !dialog.open)store.review({id:review.id,thread:review.thread});
      else if(!dialog.open && (!intent || !store.command(intent)))launch.click();
    };
    void start().catch(()=>{if(!signal.aborted)fail(true);});
    return ()=>{unsubscribe?.();clear();};
  },[web,intent,review]);
  return createPortal(<>
    <div ref={host} data-zalo-shop="" />
    {oa && <OaDialog close={()=>showOa(false)}/>}
    {failed && <div className="ui-scrim fixed inset-0 z-[90] grid place-items-center p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby="zalo-error" className="ui-modal p-5">
        <p id="zalo-error">{t("zaloConnect.failed")}</p>
        <button type="button" className="ui-button mt-3" onClick={close} title={t("common.close")}><ActionIcon label={t("common.close")} name="X" /></button>
      </div>
    </div>}
  </>,document.body);
}

function OaDialog({close}:{close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} aria-label={t("zaloOaPilot.title")} onCancel={close}
    className="ui-modal m-auto max-h-[90dvh] w-[min(94vw,36rem)] overflow-y-auto p-5">
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-semibold">{t("zaloOaPilot.title")}</h2>
      <button className="ui-button min-h-11" type="button" onClick={close} title={t("common.close")}><ActionIcon label={t("common.close")} name="X" /></button>
    </div>
    <ZaloOaPilot embedded />
  </dialog>;
}
