// Modified for StartupBot.
import printerMark from "@/assets/retail/printer.png";
import posMark from "@/assets/retail/pos.png";
import kiotvietMark from "@/assets/retail/kiotviet.png";
import sapoMark from "@/assets/retail/sapo.png";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, Plus, Printer, RefreshCw, X } from "lucide-react";
import { intlLocale, t } from "@/lib/i18n";
import { useActiveLocale } from "@/lib/use-active-locale";
import type { LocaleKey } from "@/locales";
import { businessRequest, type AppKey, type Catalog, type Counter, type Inventory, type Proof, type Provider } from "@/lib/business-client";
import { copyText } from "@/lib/copy-text";
import { sha256Hex } from "@/lib/sha256";
import { Select } from "./Select";
import ZaloShopPanel from "./ZaloShopPanel";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { matchesCatalogSearch } from "../../shared/app-suggestions";

const marks={printer:printerMark,pos:posMark,kiotviet:kiotvietMark,sapo:sapoMark};
const keys:AppKey[]=["printer","pos","kiotviet","sapo"];
function title(key:AppKey){
  return {printer:t("business.printer.title"),pos:"POS",kiotviet:"KiotViet Retail",sapo:"Sapo Web"}[key];
}
const field="block w-full min-w-0 min-h-12 mt-1 rounded-xl border border-ink-secondary bg-app px-3 py-2 text-base text-ink";
const picker="mt-1 min-h-12 w-full";
const button="ui-button min-h-12 max-w-full whitespace-normal";
const disconnectButton=button+" mt-2 w-full border-danger";
const blank:Inventory={links:[],sources:[]};
const accountChanged=(error:unknown)=>error instanceof Error && ["account_changed","sign_in","unauthorized"].includes(error.message);
async function counterSources(sources:Inventory["sources"]){
  const names=sources.map(s=>s.name?.replace(/[\p{Cc}\p{Cf}\s]+/gu," ").trim().normalize("NFC") ?? "");
  const counts=new Map<string,number>();
  for(const name of names){
    const key=name.toLowerCase();
    counts.set(key,(counts.get(key)??0)+1);
  }
  return Promise.all(sources.map(async(source,i)=>{
    const title=names[i]!;
    const anonymous=!title || /^[0-9]+$/.test(title);
    if(!anonymous && counts.get(title.toLowerCase())===1)return {...source,name:title};
    const code=(await sha256Hex(new TextEncoder().encode(source.thread))).slice(0,10).toUpperCase();
    return {...source,name:(anonymous?"Zalo":title)+" · "+code};
  }));
}
type Props={web:boolean;enabled:boolean;search:string;category:string|null;connected:boolean;initial?:string;refreshKey?:number};
export function useBusinessApps({web,enabled,search,category,connected,initial,refreshKey}:Props){
  useActiveLocale();
  const [open,setOpen]=useState<AppKey|undefined>(()=>keys.find(k=>initial==="@counter-"+k));
  const [inventory,setInventory]=useState<Inventory>(blank);
  const [version,setVersion]=useState(0);
  const available=enabled && (web || !!window.ogb?.personalAccount?.businessApi);
  useEffect(()=>{
    if(!available)return;
    const c=new AbortController();
    const reset=()=>{c.abort();setOpen(undefined);setInventory(blank);setVersion(n=>n+1);};
    const off=window.ogb?.personalAccount?.onChange?.(reset);
    const loadInventory=async()=>{
      if(!web && !await window.ogb?.personalAccount?.state())return blank;
      if(c.signal.aborted)return blank;
      const {binding}=await businessRequest<{binding:string}>(web,"identity",{},c.signal);
      return businessRequest<Inventory>(web,"list",{binding},c.signal);
    };
    void loadInventory().catch(()=>blank).then(data=>{if(!c.signal.aborted)setInventory(data);});
    return ()=>{c.abort();off?.();};
  },[available,version,web,refreshKey]);
  const linked=(key:AppKey)=>key==="printer"?inventory.sources.some(s=>s.printing):
    key!=="pos" && inventory.links.some(s=>s.provider===key);
  const shown=available && (!category || ["sales and crm","productivity","business","finance"].includes(category.toLowerCase()))?
    keys.filter(key=>(!connected || linked(key)) && matchesCatalogSearch(title(key)+" "+(key==="printer"?"máy in printer phiếu receipt":"POS bán hàng sales"),search)):[];
  const close=useCallback(()=>{setOpen(undefined);setVersion(n=>n+1);},[]);
  return {count:available?keys.filter(linked).length:0,visible:shown.length>0,
    cards:available && <>
      {shown.length>0 && <div className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,17.25rem),1fr))] gap-2">{shown.map(key=>{
        return <button key={key} type="button" data-native-card={key} aria-haspopup="dialog" onClick={()=>setOpen(key)}
          className="@container/business flex min-h-[64px] w-full min-w-0 flex-wrap items-center gap-2 rounded-xl px-2 py-2 text-start text-ink hover:bg-raised/40">
          <span className="flex min-w-0 grow basis-32 items-center gap-2 @max-[14.5rem]/business:basis-[7.5rem]">
            <img src={marks[key]} alt="" className="size-[40px] shrink-0 object-contain @max-[14.5rem]/business:size-8" />
            <span className="min-w-0 [overflow-wrap:anywhere]"><span className="block font-semibold">{title(key)}</span>
              <span className="block text-ink-secondary">{t("business.beta")}</span></span>
          </span>
          <span className="ms-auto flex min-h-12 max-w-full items-center gap-1 rounded-full bg-control px-3 py-2 font-medium [overflow-wrap:anywhere] @max-[18rem]/business:px-2">
            {!linked(key) && <Plus className="shrink-0 @max-[14.5rem]/business:hidden" size={16} aria-hidden="true" />}{linked(key)?t("apps.mcp.manage"):t("connectors.action.connect")}</span>
        </button>;
      })}</div>}
      {open && <BusinessDialog web={web} initial={open} close={close}/>}
    </>};
}

type DialogProps={web:boolean;initial:AppKey;close:()=>void};
export function BusinessDialog(props:DialogProps){
  const [back,setBack]=useState<AppKey>();
  const [inZalo,setInZalo]=useState(false);
  if(inZalo)return <ZaloShopPanel web={props.web} intent="" close={()=>setInZalo(false)}/>;
  return <CounterDialog {...props} initial={back??props.initial} openZalo={panel=>{setBack(panel);setInZalo(true);}}/>;
}
function CounterDialog({web,initial,close,openZalo}:DialogProps & {openZalo:(panel:AppKey)=>void}){
  const locale=useActiveLocale();
  const numberLocale=intlLocale();
  const money=useMemo(()=>new Intl.NumberFormat(numberLocale,{style:"currency",currency:"VND"}).format,[numberLocale]);
  const ref=useRef<HTMLDivElement>(null);
  useModalDialog(ref,close,{cycleTab:true});
  const lifetime=useRef<AbortController|null>(null);
  const startup=useRef<Promise<void>|null>(null);
  const working=useRef(false),binding=useRef("");
  const [panel,setPanel]=useState(initial);
  const [webAccount,setWebAccount]=useState("");
  const [data,setData]=useState<Inventory>(blank),[s,setShop]=useState<Counter>();
  const [provider,setProvider]=useState<Provider>(initial==="sapo"?"sapo":"kiotviet");
  const [catalog,setCatalog]=useState<Catalog>(),[proof,setProof]=useState<Proof>();
  const [canRemember,setCanRemember]=useState(false),[remember,setRemember]=useState(true);
  const [devices,setDevices]=useState<string[]>([]),[device,setDevice]=useState(""),[width,setWidth]=useState(80);
  const [order,setOrder]=useState(""),[branch,setBranch]=useState(0),[busy,setBusy]=useState(false);
  const [issued,setIssued]=useState<{id:string;text:string}>();
  const [entry,setEntry]=useState<{id:string;pin:string}>();
  const [expiredThrough,setExpiredThrough]=useState(0);
  const [notice,setNotice]=useState<{key:LocaleKey;values?:Record<string,string|number>;queuedOrder?:string}>();
  const [pendingRead,setPendingRead]=useState<(NonNullable<typeof notice> & {thread?:string})>();
  const showNotice=(key:LocaleKey,values?:Record<string,string|number>)=>setNotice({key,values});
  const status=useRef<HTMLDivElement>(null);
  const invalidStore=notice?.key==="business.retail.storeFormat";
  useLayoutEffect(()=>{
    if(notice && !busy)status.current?.scrollIntoView({block:invalidStore?"end":"nearest"});
  },[notice,busy,invalidStore]);
  const until=s?.cashier?.until;
  const invitation=until && until>Math.max(Date.now(),expiredThrough) ? s?.cashier?.invitation : undefined;
  const code=issued && issued.id===invitation ? issued.text : undefined;
  const pin=entry && entry.id===invitation ? entry.pin : "";
  const currentCode=useRef(code);
  currentCode.current=code;
  useEffect(()=>{
    setIssued(previous=>previous?.id===invitation ? previous : undefined);
    setEntry(previous=>previous?.id===invitation ? previous : undefined);
    if(!invitation || !until)return;
    const timer=window.setTimeout(()=>setExpiredThrough(until),Math.max(0,until-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[invitation,until]);
  const [ready,setReady]=useState(false);
  const link=data.links.find(l=>l.provider===provider);
  const api=<T,>(action:string,params:Record<string,unknown>={})=>businessRequest<T>(web,action,{...params,binding:binding.current},lifetime.current?.signal);
  const scope={slot:s?.slot,thread:s?.thread,revision:s?.revision,authority:s?.authority};
  const destination={...scope,provider,...(provider==="kiotviet"?{branch}:{}),order,link:link?.id};
  const clear=()=>{setProof(undefined);setOrder("");setEntry(undefined);setIssued(undefined);};
  async function run(work:()=>Promise<void>,fallback:LocaleKey="business.status.unconfirmed"){
    if(working.current)return;
    working.current=true;setBusy(true);setNotice(undefined);
    try{await work();}catch(e){
      setProof(undefined);
      const reason=e instanceof Error?e.message:"";
      if(accountChanged(e)){
        binding.current="";setData(blank);setShop(undefined);setCatalog(undefined);clear();setReady(false);setPendingRead(undefined);
        showNotice("business.status.signIn");
      }else if(reason==="check_notes")showNotice("business.transfer.notes",{orders:order});
      else if(reason==="check_destination")showNotice("business.transfer.checkDestination");
      else if(["check_item","check_order"].includes(reason))showNotice("business.status.checkItems");
      else showNotice(fallback);
    }finally{working.current=false;setBusy(false);}
  }
  async function afterWrite(key:LocaleKey,values?:Record<string,string|number>){
    // Once a write is acknowledged, a failed read must not invite another submission.
    setProof(undefined);
    try{
      await refresh();
      showNotice(key,values);
    }catch(error){
      if(accountChanged(error))throw error;
      setPendingRead({key,values,thread:s?.thread});
      setReady(false);
      clear();setShop(undefined);setCatalog(undefined);setData(blank);
      showNotice("business.status.lost");
    }
  }
  async function transfer(token:string){
    let result:{result:string;remote?:string};
    try{
      result=await api("transfer",{...destination,token,consent:true});
    }catch(error){
      if(error instanceof Error && error.message==="refresh")return afterWrite("business.transfer.preview",{order});
      if(accountChanged(error) || (error instanceof Error && ["check_notes","check_item","check_order"].includes(error.message)))throw error;
      return afterWrite("business.transfer.checkDestination");
    }
    const remote=typeof result.remote==="string" && /^[1-9]\d{0,18}$/.test(result.remote)?result.remote:undefined;
    await afterWrite(remote && result.result==="submitted"?"business.transfer.sent":
      remote && result.result==="changed"?"business.transfer.orderChanged":"business.transfer.checkDestination",{order:remote??""});
  }
  async function refresh(thread=s?.thread){
    const list=await api<Inventory>("list");
    const source=list.sources.find(x=>x.thread===thread)??list.sources.find(x=>!x.inboxOnly)??list.sources[0];
    setData({...list,sources:await counterSources(list.sources)});
    if(!list.links.some(l=>l.provider===provider) && panel==="pos" && list.links[0])setProvider(list.links[0].provider);
    setCatalog(undefined);setProof(undefined);setOrder("");setBranch(0);
    if(source?.thread!==s?.thread){clear();setShop(undefined);}
    if(source){
      try{
        setShop(await api<Counter>("details",{slot:source.slot,thread:source.thread}));
      }catch(error){
        setShop(undefined);clear();throw error;
      }
    }
    if(!web && panel==="printer")await loadDevices();
  }
  async function loadDevices(){
    const {devices,canRemember}=await api<{devices:string[];canRemember:boolean}>("devices");
    setCanRemember(canRemember);
    setDevices(devices);setDevice(old=>devices.includes(old)?old:devices.length===1?devices[0]!:"");
  }
  function openPrinter(){
    void run(async()=>{
      if(!web)await loadDevices();
      clear();
      setPanel("printer");
    });
  }
  async function initialize(){
    const identity=await api<{binding:string;account?:string}>("identity");
    if(!identity.binding || binding.current && identity.binding!==binding.current)throw Error("account_changed");
    setWebAccount(web && typeof identity.account==="string" && identity.account.includes("@") ? identity.account : "");
    binding.current=identity.binding;await refresh(pendingRead?.thread);setPendingRead(undefined);setReady(true);
  }
  useEffect(()=>{
    const c=new AbortController();lifetime.current=c;
    startup.current=Promise.resolve().then(async()=>{
      if(!c.signal.aborted)await run(initialize);
    });
    return ()=>c.abort();
  },[]);
  useEffect(()=>{
    if(!web)return;
    let sequence=0;
    const recheck=async()=>{
      const epoch=++sequence;
      const container=ref.current;
      if(!container)return;
      container.inert=true;container.style.visibility="hidden";
      if(document.hidden)return;
      try{
        // pageshow can arrive before the first identity response on a cold launch.
        if(!binding.current)await startup.current;
        if(epoch!==sequence || document.hidden)return;
        const expected=binding.current;
        const next=await api<{binding:string}>("identity");
        if(epoch!==sequence)return;
        if(!expected || next.binding!==expected || binding.current!==expected){close();return;}
        container.inert=false;container.style.visibility="";
      }catch{if(epoch===sequence)close();}
    };
    document.addEventListener("visibilitychange",recheck);
    window.addEventListener("pageshow",recheck);
    if(document.hidden)void recheck();
    return ()=>{
      sequence++;
      document.removeEventListener("visibilitychange",recheck);
      window.removeEventListener("pageshow",recheck);
    };
  },[web,close]);
  useEffect(()=>{
    if(!s || !ready || !["printer","pos"].includes(panel))return;
    const timer=setInterval(()=>{
      if(working.current || document.hidden || proof)return;
      const current=lifetime.current;
      void api<Counter>("details",{slot:s.slot,thread:s.thread}).then(next=>{
        if(!working.current && current && !current.signal.aborted)setShop(old=>old?.thread===next.thread && old.revision<=next.revision?next:old);
      }).catch(()=>{if(current && !current.signal.aborted && !working.current){binding.current="";setReady(false);setData(blank);setShop(undefined);setCatalog(undefined);clear();showNotice("business.status.lost");}});
    },6000);
    return ()=>clearInterval(timer);
  },[s?.thread,panel,ready,!!proof]);
  function command(action:string,extra:Record<string,unknown>={}){
    void run(async()=>{
      const next=await api<Counter & {cancelled?:boolean}>(action,{...scope,...extra,consent:true});
      if(next.cancelled)return;
      setShop(next);
      if(next.code && next.cashier?.invitation)setIssued({id:next.cashier.invitation,text:next.code});
      setEntry(undefined);
      if(action==="posPrint" && typeof extra.order==="string"){
        setOrder("");
        setNotice({key:"business.status.printQueued",queuedOrder:extra.order});
      }else showNotice(action==="cashierPair" && !next.cashier?.paired?"business.status.invalidCode":"business.status.updated");
    });
  }
  const openCatalog=async()=>{
    const next=await api<Catalog>("catalog",{provider,link:link?.id});
    setCatalog(next);setBranch(next.branches.length===1?next.branches[0]!.id:0);setProof(undefined);
  };
  async function previewOrder(){
    const next=await api<Proof>("preview",destination);
    if(provider==="kiotviet" && (!next.branch || next.branch!==catalog?.branches.find(b=>b.id===branch)?.name)){
      setProof(undefined);setCatalog(undefined);setBranch(0);setOrder("");
      showNotice("business.status.unconfirmed");
      return;
    }
    setProof(next);
  }
  function connect(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=e.currentTarget;
    const values=new FormData(form);
    const store=String(values.get("store")).toLowerCase().trim();
    if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(store)){
      showNotice("business.retail.storeFormat");
      form.querySelector<HTMLInputElement>('[name="store"]')?.focus({preventScroll:true});
      return;
    }
    for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
    void run(async()=>{
      await api("connect",{store,provider,key:String(values.get("key")).trim(),
        secret:String(values.get("secret")).trim(),consent:true});
      await afterWrite("business.retail.connected");
    },"business.retail.checkConnection");
  }
  const printer=s?.printer;
  const sourceOptions=data.sources.map((a,i)=><option value={i} key={a.thread}>{a.name}</option>);
  const sourceIndex=data.sources.findIndex(a=>a.thread===s?.thread);
  function selectSource(index:string){
    const source=data.sources[Number(index)];
    if(source)void run(()=>refresh(source.thread));
  }
  const selectedSource=sourceIndex>=0 && <span className="mt-1 block text-ink-secondary">
    <bdi>{data.sources[sourceIndex]?.name}</bdi>
  </span>;
  const noticeVisible=!notice?.queuedOrder || s?.orders.some(o=>o.id===notice.queuedOrder && o.printState==="queued");
  const receipt=pendingRead??notice;
  const message=<div ref={status} id="counter-status" role="status" aria-live="polite" className="shrink-0 scroll-my-2">
    {busy?t("common.checking"):receipt && noticeVisible && <>
      {receipt.key==="business.transfer.preview" && <><bdi>{receipt.values?.order}</bdi> · {t("personalInbox.notSent")} · </>}
      {t(receipt.key,receipt.values)}
      {receipt.key==="business.transfer.orderChanged" && receipt.values?.order && <bdi> #{receipt.values.order}</bdi>}
      {pendingRead && <p>{t("business.status.lost")}</p>}
    </>}
  </div>;
  const pickup=s?.orders.filter(o=>o.phase==="kitchen" && o.pickup && !o.paid && !o.paymentReview && !o.hold && !o.transfer && !o.sample)??[];
  const eligible=pickup.filter(o=>!o.hasInstruction && !o.unsupportedQuantity && !o.fee);
  const withNotes=pickup.filter(o=>o.hasInstruction).map(o=>o.id);
  const transfers=s?.orders.filter(o=>o.transfer)??[];
  const pending=transfers.filter(o=>!["checked","submitted"].includes(o.transfer!.state));
  const slips=s?.orders.filter(o=>!o.sample && !o.hold && !o.paymentReview && ["kitchen","shipping","done"].includes(o.phase))??[];
  const printable=slips.filter(o=>!o.printState || ["missed","skipped"].includes(o.printState));
  const queued=slips.filter(o=>o.printState==="queued" && !printer?.uncertain.includes(o.id)).map(o=>o.id);
  const previous=slips.filter(o=>o.printState==="submitted");
  const [replacement,setReplacement]=useState("");
  useEffect(()=>setReplacement(""),[s?.thread]);
  // A closed native picker can truncate two different orders to the same prefix.
  const selectedOrder=(items:Counter["orders"],id:string)=>{
    const selected=items.find(o=>o.id===id);
    return selected && <span data-selected-order="" aria-live="polite" className="mt-1 flex flex-wrap justify-between gap-x-2 font-medium tabular-nums">
      <bdi>{selected.id}</bdi><bdi>{money(selected.total)}</bdi>
    </span>;
  };
  const selection=(items:Counter["orders"])=><label>{t("business.order.label")}
    <Select size="body" className={picker} aria-label={t("business.order.label")} value={order} onChange={e=>{setOrder(e.target.value);setProof(undefined);}}>
      <option value="">{t("business.order.choose")}</option>
      {items.map(o=><option key={o.id} value={o.id}>{o.id} · {money(o.total)}</option>)}</Select>
    {selectedOrder(items,order)}</label>;
  return createPortal(<div ref={ref} role="dialog" aria-modal="true" aria-labelledby="counter-title" tabIndex={-1}
    className="ui-scrim pointer-events-auto fixed inset-0 z-[90] flex items-center justify-center p-[min(3vw,0.75rem)] sm:p-6">
    <div className="ui-modal @container flex max-h-[90dvh] w-full min-w-0 max-w-lg flex-col gap-3 overflow-y-auto overscroll-contain p-[min(4vw,1rem)] text-base text-ink [overflow-wrap:anywhere] [&_.ui-button]:text-base">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <h2 id="counter-title" className="min-w-0 grow basis-[10rem] font-semibold">{title(panel)} <span className="font-normal text-ink-secondary">{t("business.beta")}</span></h2>
        <div className="flex shrink-0 gap-2">
          <button type="button" className={button} aria-label={t("organization.refresh")} disabled={busy} onClick={()=>void run(initialize)}><RefreshCw size={18}/></button>
          <button type="button" className={button} aria-label={t("common.close")} onClick={close}><X size={18}/></button>
        </div>
      </div>
      {!invalidStore && message}
      {ready && <div className="min-h-0 min-w-0 overflow-y-auto px-1 pb-3 @max-xs:shrink-0 @max-xs:overflow-visible">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        {webAccount && <p className="break-words text-ink-secondary" data-retail-account="">
          {t("business.webAccount",{account:webAccount})}
        </p>}
        {(panel==="printer" || panel==="pos") && (data.sources.length?<label>{t("business.order.source")}
          <Select size="body" className={picker} aria-label={t("business.order.source")} value={sourceIndex} onChange={e=>selectSource(e.target.value)}>
            {sourceOptions}</Select>{selectedSource}</label>:
          <button type="button" className={button} onClick={()=>openZalo(panel)}>{t("zaloConnect.title")}</button>)}
        {!data.sources.length && link && (panel==="kiotviet" || panel==="sapo") &&
          <button type="button" className={button} onClick={()=>openZalo(panel)}>{t("zaloConnect.title")}</button>}
        {s && !s.automatic && (panel==="printer" || panel==="pos" || link) && <>
          <p>{t("business.order.enableOrdering")}</p>
          <button type="button" className={button} onClick={()=>openZalo(panel)}>{t("business.openZalo")}</button>
        </>}
        {panel==="printer" ? <>
          <p>{t("business.printer.desktopGuide")}</p>
          {printer?.enabled?<><div>
            <p>{printer.remembered?t("business.printer.remembered"):t("business.printer.until",{time:new Date(printer.until).toLocaleString(numberLocale)})}</p>
            <p><strong>{t("business.printer.waiting",{count:printer.waiting.toLocaleString(numberLocale)})}</strong>
              {queued.length>0 && <> · <bdi>{queued.join(", ")}</bdi></>}</p>
          </div>
            {printer.online===false && <p role="alert">{t("business.printer.offline")}</p>}
            {printer.last && <p>{printer.last.order} · {printer.last.state==="submitted"?t("business.printer.submitted"):t("business.printer.checkCounter")}</p>}
            {printer.automatic && printer.waiting>0 && <p>{t("business.printer.keepQueue")}</p>}
            <button type="button" className={button} onClick={()=>command("posMode",{automatic:!printer.automatic})}>
              {printer.automatic?t("business.printer.turnOffAuto"):t("business.printer.turnOnAuto")}</button>
            {printable.some(o=>o.printState==="missed") && <p>{t("business.printer.missed")}</p>}
            {previous.length>0 && <details><summary className="min-h-12 cursor-pointer">{t("business.printer.damaged")}</summary>
              <label>{t("business.printer.beforeReprint")}
                <Select size="body" className={picker} aria-label={t("business.printer.beforeReprint")} value={replacement} onChange={e=>setReplacement(e.target.value)}>
                  <option value="">{t("business.printer.chooseSubmitted")}</option>
                  {previous.map(o=><option key={o.id} value={o.id}>{o.id} · {money(o.total)}</option>)}
                </Select>
                {selectedOrder(previous,replacement)}
              </label>
              <button className={button} disabled={!previous.some(o=>o.id===replacement)} onClick={()=>{
                command("checkHandoff",{order:replacement,kind:"print"});setReplacement("");
              }}>{t("business.printer.needReplacement")}</button>
            </details>}
            {s?.orders.filter(o=>o.printState==="checked" && !o.hold && !o.paymentReview && ["kitchen","shipping","done"].includes(o.phase)).map(o=>
              <details key={o.id}><summary className="min-h-12 cursor-pointer">{t("business.printer.reprint",{order:o.id})} · {money(o.total)}</summary>
                <p>{t("business.printer.reprintGuide")}</p>
                <button className={button} onClick={()=>command("posPrint",{order:o.id,copy:true})}>{t("business.printer.confirmReprint",{order:o.id})}</button>
              </details>)}
            {printable.length>0 && <>{selection(printable)}<button className={button} disabled={!order || !printable.some(o=>o.id===order)} onClick={()=>command("posPrint",{order})}>{t("business.printer.printSlip")}</button></>}
            <details key={JSON.stringify([s?.thread,printer.at,queued])}>
              <summary className="min-h-12 cursor-pointer">{t("connectors.disconnect")} · {title("printer")}</summary>
              {selectedSource}
              <p>{t("business.printer.waiting",{count:printer.waiting.toLocaleString(numberLocale)})}{queued.length>0 && <> · <bdi>{queued.join(", ")}</bdi></>}</p>
              <button type="button" className={disconnectButton} onClick={()=>command("posStop")}>{t("business.printer.stop")}</button>
            </details></>:
            web?<p>{t("business.printer.pairOnDesktop")}</p>:
            devices.length?<><label>{t("business.printer.device")}<Select size="body" className={picker} aria-label={t("business.printer.device")} value={device} onChange={e=>setDevice(e.target.value)}>
              <option value="">{t("business.printer.chooseDevice")}</option>{devices.map(d=><option key={d}>{d}</option>)}</Select>
              {device && devices.includes(device) && <bdi className="mt-1 block text-ink-secondary">{device}</bdi>}</label>
              <label>{t("business.printer.paperWidth")}<Select size="body" className={picker} aria-label={t("business.printer.paperWidth")} value={width} onChange={e=>setWidth(Number(e.target.value))}>
                <option value={210}>A4</option>{[80,58].map(mm=><option key={mm} value={mm}>{mm.toLocaleString(numberLocale,{style:"unit",unit:"millimeter"})}</option>)}</Select></label>
              <button className={button} disabled={!device} onClick={()=>void run(async()=>{
                const r=await api<{cancelled?:boolean;submitted:boolean}>("printTest",{device,width,language:locale==="vi"?"vi":"en"});
                if(!r.cancelled)showNotice(r.submitted?"business.printer.testSubmitted":"business.printer.testUnconfirmed");
              })}>{t("business.printer.test")}</button>
              {canRemember && <label className="flex min-h-12 items-center gap-2"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)} className="size-5 shrink-0"/>{t("business.printer.remember")}</label>}
              <button className={button} disabled={!s?.automatic || !device} onClick={()=>command("pairPrinter",{device,width,remember:canRemember && remember,language:locale==="vi"?"vi":"en"})}>{canRemember && remember?t("business.printer.pair"):t("business.printer.pairTemporary")}</button></>:
              <p>{t("business.printer.install")}</p>}
          {!!printer?.uncertain.length && <section>
            <strong>{t("business.printer.review",{count:printer.uncertain.length.toLocaleString(numberLocale)})}</strong>
            {selectedSource}
            <p>{t("business.printer.reviewBeforeClose")}</p>
            {printer.uncertain.map(id=><div key={id} className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <bdi>{id}</bdi>
              <button className={button} onClick={()=>command("checkHandoff",{kind:"print",order:id})}>{t("business.order.checked")} · {id}</button>
            </div>)}
          </section>}
          {s?.automatic && <details><summary className="min-h-12 cursor-pointer">{t("business.cashier.title")}</summary>
            {s.cashier?.paired?<><p>{t("business.cashier.commandGuide")}</p>
              <button className={button} onClick={()=>command("cashierForget")}>{t("business.cashier.remove")}</button></>:
              invitation && s.cashier?.challenge?<><label>{t("business.cashier.pin")}<input className={field} inputMode="numeric" maxLength={6} value={pin} onChange={e=>setEntry({id:invitation,pin:e.target.value})}/></label>
                <button className={button} disabled={!/^\d{6}$/.test(pin)} onClick={()=>command("cashierPair",{candidate:pin})}>{t("approval.action.confirm")}</button></>:
              code?<p>{t("business.cashier.inviteGuide")} <code className="select-all">{code}</code>
                <button type="button" className={button} aria-label={t("business.cashier.copyCommand")} onClick={async()=>{
                  if(!until || Date.now()>=until)return;
                  const result=await copyText(code);
                  if(currentCode.current!==code || Date.now()>=until || lifetime.current?.signal.aborted)return;
                  showNotice(result==="copied"?"business.cashier.copied":
                    "business.cashier.copyManually");
                }}><Copy size={18}/></button></p>:
              <button className={button} onClick={()=>command("cashierInvite")}>{t("business.cashier.invite")}</button>}
          </details>}
        </>:null}
        {panel==="pos" && <>
          {s?.automatic && <button type="button" className={button} onClick={openPrinter}>
            <Printer size={18} aria-hidden="true"/>{t("business.printer.pos")}
          </button>}
          <p>{t("business.transfer.intro")}</p>
          <label>{t("business.transfer.destination")}<Select size="body" className={picker} aria-label={t("business.transfer.destination")} value={provider} onChange={e=>{
            setProvider(e.target.value as Provider);setCatalog(undefined);setBranch(0);clear();
          }}><option value="kiotviet">KiotViet Retail</option><option value="sapo">Sapo Web</option></Select></label>
          {!link?<button className={button} onClick={()=>setPanel(provider)}>{t("connectors.action.connect")} {title(provider)}</button>:<>
            <p>{title(provider)} · {link.store}</p>
            {!catalog?<button className={button} onClick={()=>void run(openCatalog)}>{provider==="sapo"?t("business.order.choose"):t("business.transfer.loadCatalog")}</button>:<>
              {provider==="kiotviet"?<label>{t("business.transfer.branch")}<Select size="body" className={picker} aria-label={t("business.transfer.branch")} value={branch} onChange={e=>{setBranch(Number(e.target.value));setProof(undefined);}}>
                <option value={0}>{t("business.transfer.chooseBranch")}</option>{catalog.branches.map(a=><option key={a.id} value={a.id}>{a.name} #{a.id}</option>)}</Select>
                {catalog.branches.map(a=>a.id===branch && <bdi key={a.id} className="mt-1 block text-ink-secondary">{a.name} #{a.id}</bdi>)}</label>:<p>{t("business.transfer.sapoDestination")}</p>}
              {pickup.some(o=>o.unsupportedQuantity || o.fee) && <p>{t("business.status.checkItems")}</p>}
              {withNotes.length>0 && <p>{t("business.transfer.notes",{orders:withNotes.join(", ")})}</p>}
              {eligible.length?<>{selection(eligible)}
                <button className={button} disabled={(provider==="kiotviet" && !branch) || !eligible.some(o=>o.id===order)} onClick={()=>void run(previewOrder)}>{t("business.transfer.preview")}</button></>:
                !withNotes.length && <p>{t("business.transfer.eligible")}</p>}
              {proof?.lines && <div className="grid gap-2">
                <strong>{order} · {money(proof.total!)}</strong>
                <p>{t("business.order.source")}{selectedSource}</p>
                <p>{t("business.transfer.destination")} · {title(provider)} · <bdi>{link.store}</bdi>
                  {provider==="kiotviet" && <> · <bdi>{proof.branch} #{branch}</bdi></>}</p>
                {proof.lines.map(l=><p key={l.productCode}>{l.productName} · {l.productCode} · {l.quantity.toLocaleString(numberLocale)} × {money(l.price)}</p>)}
                <p>{t("business.transfer.stockConsent")}</p>
                <button className={button} onClick={()=>void run(()=>transfer(proof.token))}>{t("business.transfer.approve")}</button></div>}
            </>}
          </>}
          {pending.length>0 && <strong>{t("business.transfer.review",{count:pending.length.toLocaleString(numberLocale)})}</strong>}
          {[...pending,...transfers.filter(o=>["checked","submitted"].includes(o.transfer!.state))].map(o=>{
            const l=o.transfer!,d=l.destination;
            return <div key={o.id}>{o.id} · {title(l.provider)} · {d?.store}{l.provider==="kiotviet" && d?" / "+d.name+" #"+d.branch:""}
              {l.remote && <strong> · #{l.remote}</strong>}
              {l.state==="checked" || l.state==="submitted"?<> · {t(l.state==="checked"?"business.transfer.checked":"business.transfer.submitted")}</>:
                <><p>{l.state==="changed"?t("business.transfer.orderChanged"):
                  t("business.transfer.wait")}</p>
                  {selectedSource}
                  {!l.remote && l.shopCode && <bdi className="block select-all tabular-nums">{o.id} {l.shopCode}</bdi>}
                  <button className={button} onClick={()=>command("checkHandoff",{order:o.id,kind:"transfer"})}>{t("business.order.checked")} · {o.id}</button></>}</div>;
          })}
        </>}
        {(panel==="kiotviet" || panel==="sapo") && (!link?
          <form key={provider} className="grid min-w-0 gap-3" onSubmit={connect} autoComplete="off">
            <p>{t("business.retail.permissions")}</p>
            <label>{provider==="kiotviet"?t("business.retail.kiotvietStore"):t("business.retail.sapoStore")}
              <input className={field} required name="store" spellCheck={false} autoCapitalize="none" maxLength={63}
                aria-invalid={invalidStore} aria-describedby={invalidStore?"counter-status":undefined}
                onInput={()=>{if(invalidStore)setNotice(undefined);}}/></label>
            {invalidStore && message}
            <label>{provider==="kiotviet"?t("mcp.oauth.clientId"):t("model.simple.apiKey")}<input required className={field} name="key" type="password" autoComplete="new-password" maxLength={256}/></label>
            <label>{provider==="kiotviet"?t("mcp.oauth.clientSecret"):t("business.retail.apiSecret")}<input required className={field} name="secret" type="password" autoComplete="new-password" maxLength={512}/></label>
            <p>{t("business.retail.storeConsent")}</p>
            <button type="submit" className={button}>{t("business.retail.connect")}</button>
          </form>:<>
            <strong>{title(provider)} · {link.store}</strong>
            <button className={button} onClick={()=>void run(openCatalog)}>{t("business.retail.view")}</button>
            {catalog && <details open><summary>{t("business.retail.items",{count:catalog.products.length.toLocaleString(numberLocale)})}</summary>
              {catalog.products.slice(0,50).map(p=><p key={p.code}>{p.name} · {p.code} · {money(p.price)}</p>)}
              {catalog.products.length>50 && <p>{t("business.retail.firstFifty")}</p>}</details>}
            {s && <><label>{t("business.retail.priceDestination")}<Select size="body" className={picker} aria-label={t("business.retail.priceDestination")} value={sourceIndex} onChange={e=>selectSource(e.target.value)}>
              {sourceOptions}</Select>{selectedSource}</label>
              <button className={button} disabled={!s.automatic} onClick={()=>void run(async()=>setProof(await api<Proof>("prices",destination)))}>{t("business.retail.compare")}</button></>}
            {s && proof?.changes && (proof.changes.length?<>{proof.changes.map(c=><p key={c.name}>{c.name} · {money(c.price)} → {money(c.value)}</p>)}
              <p className="break-words"><bdi>{title(provider)} · {link.store}</bdi> → <bdi>Zalo · {data.sources[sourceIndex]?.name}</bdi></p>
              <button className={button} onClick={()=>void run(async()=>{
                await api("applyPrices",{...destination,token:proof.token,consent:true});await afterWrite("business.retail.savedPrices");
              })}>{t("business.retail.apply")} · Zalo ({proof.changes.length})</button></>:<p>{t("business.retail.noChanges")}</p>)}
            <button className={button} onClick={()=>{setPanel("pos");setProof(undefined);}}>{t("business.retail.openPos")}</button>
            <details key={link.id}>
              <summary className="min-h-12 cursor-pointer">{t("connectors.disconnect")} · {title(provider)}</summary>
              <strong>{title(provider)} · <bdi>{link.store}</bdi></strong>
              <button type="button" className={disconnectButton} onClick={()=>void run(async()=>{
                await api("disconnect",{provider,link:link.id,consent:true});await afterWrite("business.retail.removed");
              })}>{t("business.retail.disconnect")}</button>
            </details>
          </>)}
        </fieldset>
      </div>}
    </div>
  </div>,document.body);
}
