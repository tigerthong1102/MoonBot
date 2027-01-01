import { ActionIcon } from "@/components/ActionIcon";
import {copyText} from "@/lib/clipboard-write";
import { Select } from "./Select";
import { linkedAccountName } from "./AppTile";
import { useEffect, useRef, useState, type RefObject } from "react";
import { t } from "@/lib/i18n";
import { botAppScope } from "@/lib/bot-app-access";
import { hiddenFromSidebar } from "@/lib/default-bot";
import { appendComposerDraft, availableChatDraft } from "@/lib/drafts";
import { newChatThreadId } from "@/state/new-chat";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { isPlaceId } from "../../shared/place-ids";
import { reserveConnectionPage } from "@/lib/connector-oauth";
import type { ConnectorStatus } from "@/lib/connector-status";
import { api } from "@/state/api";

const endpoint = "/api/connectors/";
const submit = (path: string, body: unknown = {}) => api(endpoint + path, { method:"POST", body:JSON.stringify(body) });
const primary = "ui-button ui-button-primary min-h-9 px-3 text-[13px]";
const minor = "ui-button ui-button-ghost min-h-9 text-[13px]";
const field = "w-full min-w-0 rounded-lg border border-hairline bg-menu px-3 py-2 text-sm text-ink";
type Review = {ticket:string;operation:{tool:string;arguments:Record<string,unknown>}};
type Account = {slug:string;id:string;title:string};

function LinkedChat({slug,label}:{slug:string;label:string}) {
  const bots=useStoreSelector(s=>s.bots);
  const selected=useStoreSelector(s=>s.selectedId);
  const viewer=useStoreSelector(s=>s.config?.profile?.email);
  const opening=useStoreSelector(s=>s.newChat);
  const dispatch=useStoreDispatch();
  const [occupied,setOccupied]=useState(false);
  const eligible=bots.filter(bot=>!isPlaceId(bot.id) && !bot.hidden && !hiddenFromSidebar(bot,viewer) && bot.yourAccess!=="view" &&
    !bot.connectorTools && botAppScope(bot,slug)!==null);
  const bot=eligible.find(b=>b.id===selected) ?? eligible[0];
  if(!bot || bots.some(b=>b.name.trim().toLowerCase()===label.trim().toLowerCase()))return null;
  function compose(){
    const draft="bot:"+bot.id+":"+newChatThreadId(bot.id);
    if(opening?.pending || !availableChatDraft(draft)){setOccupied(true);return;}
    appendComposerDraft(draft,"@"+label+" ");
    dispatch({type:"togglePlugins",open:false});
    dispatch({type:"newTask",botId:bot.id});
  }
  return <div className="mt-1 grid gap-1">
    <button className={primary+" min-h-11 whitespace-normal break-words py-2"} data-linked-chat="" onClick={compose}>
      {t("apps.browser.chat",{bot:bot.name,app:label})}
    </button>
    {occupied?<p role="status">{t("apps.browser.draft")}</p>:<p className="text-ink-secondary">{t("apps.browser.readHint")}</p>}
  </div>;
}

function AppAction({accounts,initial,linked}:{accounts:Account[]; initial:string; linked?:string}) {
  const [selected,select] = useState(accounts.find(a=>a.slug===initial)?.id);
  const choose=!!linked && accounts.length>1;
  const current = accounts.find(a=>a.id===selected) ?? (choose ? undefined : accounts[0]);
  const [expanded,expand] = useState(!!initial);
  return <div>
    {linked && !choose && <>
      <p className="break-words font-medium" dir="auto">{accounts[0].title}</p>
      <LinkedChat slug={accounts[0].slug} label={linked}/>
    </>}
    {choose && <p>{t("apps.browser.choose")}</p>}
    {!linked && !expanded && <p className="text-ink-secondary">{t("apps.browser.hint")}</p>}
    <button className={minor} aria-expanded={expanded} onClick={()=>expand(!expanded)}>
      {t("apps.browser.use")} {expanded?"−":"+"}
    </button>
    {expanded && <div className="grid min-w-0 gap-2 py-2">
      {(!linked || choose) && <Select native size={linked ? "body" : "lg"} aria-label={t("apps.filter.connected")} className="w-full max-w-full" value={current?.id??""} onChange={e=>select(e.target.value)}>
        {choose && <option value="" disabled>{t("model.account")}</option>}
        {accounts.map(a=><option value={a.id} key={a.id}>{a.title}</option>)}
      </Select>}
      {current && <ReviewAction key={current.id} account={current} initial={current.slug===initial}/>}
    </div>}
  </div>;
}

function ReviewAction({account,initial}:{account:Account;initial:boolean}){
  const [text,edit] = useState(()=>initial?document.querySelector<HTMLTextAreaElement>("main textarea")?.value??"":"");
  const [review,setReview]=useState<Review>();
  const [result,setResult]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [copied,setCopied]=useState(false);
  useEffect(()=>{
    if (!copied) return;
    const timer = setTimeout(()=>setCopied(false),1500);
    return ()=>clearTimeout(timer);
  },[copied]);
  async function run(confirmed:boolean){
    if(busy|| (confirmed&&!review))return;
    setBusy(true);setError("");setResult("");setCopied(false);
    const {slug,id}=account;
    try{
      if(confirmed){
        setReview(undefined);
        const response=await submit("execute",{slug,id,...review,confirm:true});
        setResult(response.result+(response.truncated?"\n…":""));
      } else setReview(await submit("plan",{slug,id,text}));
    }catch{
      setError(confirmed?t("apps.browser.unconfirmed"):
        t("apps.browser.incomplete"));
    }finally{setBusy(false);}
  }
  return <>
    <textarea className={field} rows={2} maxLength={2500} disabled={busy} value={text}
      onChange={e=>{edit(e.target.value);setReview(undefined);setResult("");setError("");}}
      aria-label={t("apps.browser.request")} placeholder={t("apps.browser.example")}/>
    {!review && <p>{t("keys.composio.browser.disclosure")}</p>}
    {review&&<div className="min-w-0 rounded-lg bg-menu p-3">
      <strong className="break-words">{account.title} · {review.operation.tool}</strong>
      <pre dir="ltr" className="mt-1 whitespace-pre-wrap break-all text-xs">{JSON.stringify(review.operation.arguments,null,2)}</pre>
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      {review?<><button className={primary} disabled={busy} onClick={()=>void run(true)}>{t("apps.browser.confirm")}</button>
        <button className={minor} onClick={()=>setReview(undefined)}>{t("common.cancel")}</button></>:
        <button className={primary} disabled={!text.trim()||busy} onClick={()=>void run(false)}>{busy?"…":t("apps.browser.preview")}</button>}
    </div>
    {error&&<p role="alert" className="text-danger">{error}</p>}
    {result&&<div className="min-w-0 rounded-lg bg-menu p-2">
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs" dir="auto">{result}</pre>
      <button className={minor} onClick={async()=>{setCopied(false);setError("");if(await copyText(result)==="copied")setCopied(true);else{setError(t("apps.browser.copyFailed"));}}} title={t("common.copy")}><ActionIcon label={t("common.copy")} name={copied ? "Check" : "Copy"} /></button>
    </div>}
  </>;
}

export function BrowserConnections({configured,status,name,refresh,initial,accountButton,linkedSlug}:{
  linkedSlug?:string;
  configured:boolean;status:Record<string,ConnectorStatus>;name:(slug:string)=>string;refresh:(signedIn:boolean)=>void;initial:string;accountButton:RefObject<HTMLButtonElement|null>;
}){
  const [key,setKey]=useState("");
  const [busy,setBusy]=useState(false);
  const [confirmationCode,setConfirmationCode]=useState("");
  const [waiting,setWaiting]=useState("");
  const [error,setError]=useState("");
  const [orgs,setOrgs]=useState<{name:string;id:string}[]>([]);
  const generation=useRef(0);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>()=>{generation.current++;clearTimeout(timer.current);},[]);
  const accounts=Object.entries(status).filter(([slug,s])=>!linkedSlug || (slug===linkedSlug && s.connected && !s.pending))
    .flatMap(([slug,s])=>(s.accounts||[]).filter(a=>a.status==="ACTIVE")
    .map(a=>({slug,id:a.id,title:name(slug)+" · "+(linkedSlug ? linkedAccountName(a,s.accounts ?? []) : a.alias||a.id)})));
  async function request(path:string,org?:string){
    const mine=++generation.current;
    clearTimeout(timer.current);
    const launch=path==="start"?reserveConnectionPage():undefined;
    setError("");setBusy(true);
    try{
      const response=path==="cancel"||path==="forget"?await api(endpoint+(path==="cancel"?"start":"session"),{method:"DELETE"}):
        await submit(path,path==="session"?{key:key.trim()}:org?{org}:{});
      if(mine!==generation.current)return;
      if(response.state==="waiting"){
        if(launch){
          setConfirmationCode(response.confirmationCode || "");
          setWaiting(response.url);
          await launch.open(response.url);
        }
        if(mine===generation.current)timer.current=setTimeout(()=>void request("poll"),5000);
        return;
      }
      setWaiting("");setKey("");setOrgs(response.orgs||[]);
      if(response.state==="timedOut")setError(t("keys.composio.signIn.timedOut"));
      if(response.state==="linked"||path==="forget")refresh(response.state==="linked");
    }catch{
      if(mine===generation.current){setWaiting("");setError(t("keys.composio.browser.signInFailed"));}
    }finally{launch?.cancel();if(mine===generation.current)setBusy(false);}
  }
  return <section data-web-connections="" className="mb-3 min-w-0 rounded-xl bg-control/50 px-3 py-2 text-[13px] leading-5 text-ink">
    {linkedSlug && <p className="mb-1 break-words text-ink-secondary">{t("apps.browser.scope")}</p>}
    {configured?<><div className="flex flex-wrap items-center justify-between gap-x-3">
      <strong>Composio{!linkedSlug && <> · {t("apps.filter.connected")}</>}</strong>
      <button className={minor} disabled={busy} onClick={()=>void request("forget")}>{t("apps.browser.signOut")}</button>
    </div>{accounts.length>0&&<AppAction key={linkedSlug && JSON.stringify(accounts.map(a=>a.id))} accounts={accounts}
      linked={linkedSlug && name(linkedSlug)} initial={linkedSlug?"":initial}/>}</>:
    waiting?<div className="flex flex-wrap items-center justify-between gap-2">
      {confirmationCode&&<p className="w-full">{t("keys.composio.browser.verifyCode")} <strong dir="ltr" className="font-mono tracking-widest">{confirmationCode}</strong></p>}
      <a className="underline" target="_blank" rel="noopener noreferrer" href={waiting}>{t("keys.composio.signIn.waiting")}</a>
      <button className={minor} onClick={()=>void request("cancel")}>{t("common.cancel")}</button>
    </div>:orgs.length?<div>{orgs.map(o=><button disabled={busy} className={minor} key={o.id} onClick={()=>void request("choose",o.id)}>{o.name}</button>)}
      <button className={minor} onClick={()=>void request("cancel")}>{t("common.cancel")}</button></div>:
    <><div className="flex flex-wrap items-center gap-2">
      <button ref={accountButton} className={primary} disabled={busy} onClick={()=>void request("start")}>{t("keys.composio.signIn.button")}</button>
      {!linkedSlug && <span className="text-ink-secondary">{t("apps.browser.session")}</span>}
    </div>
    <details className="mt-1"><summary className="cursor-pointer text-ink-secondary max-sm:min-h-11 max-sm:py-3">{t("keys.composio.browser.key")}</summary>
      <form className="mt-1 flex gap-2 max-sm:flex-col" onSubmit={e=>{e.preventDefault();if(!busy&&key.trim())void request("session");}}>
        <input type="password" autoComplete="off" aria-label={t("keys.composio.keyLabel")} className={field} placeholder="uak_… / ak_…" value={key} onChange={e=>setKey(e.target.value)}/>
        <button className={primary} disabled={busy||!key.trim()}>{t("sidebar.connectApps")}</button>
      </form>
    </details></>}
    {error&&<p role="alert" className="text-danger">{error}</p>}
  </section>;
}
