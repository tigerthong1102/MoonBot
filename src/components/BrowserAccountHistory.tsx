import { ActionIcon } from "@/components/ActionIcon";
import { randomUuid } from "@/lib/random-uuid";
import {useEffect, useRef, useState} from "react";
import {api, ApiError} from "@/state/api";
import {t} from "@/lib/i18n";
import {useStoreSelector} from "@/state/store-select";
import {SettingsGroup,SettingsLinkRow,SettingsRows} from "./SettingsPrimitives";

type Page = {
  threads?: {id:string; title:string; updated:number}[];
  messages?: {id:string; role:string; at:number; text:string; name?:string; photos?:string[]}[];
  personal?: boolean;
  before?: string;
};
type Query = {thread?:string; before?:string};

export function BrowserAccountHistory() {
  const email=useStoreSelector(s=>s.config && "accountHistory" in s.config && s.config.accountHistory === true ? s.config.profile?.email : undefined);
  if (!email) return null;
  return <History key={email}/>;
}

function History() {
  const [query,setQuery]=useState<Query>();
  const [threadTitle,setThreadTitle]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [page,setPage]=useState<Page|null>();
  useEffect(()=>{
    if (!query) return;
    setPage(undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const control=new AbortController();
    const load=async()=>{
      if (!document.hidden) {
        try {
          const q=new URLSearchParams(query);
          const result=await api<Page>("/api/account-history?"+q,{signal:control.signal});
          if (!control.signal.aborted) setPage(result);
        } catch {
          if (!control.signal.aborted) setPage(null);
          return;
        }
      }
      if (!control.signal.aborted) timer=setTimeout(load,15000);
    };
    void load();
    return ()=>{control.abort();clearTimeout(timer);};
  },[query,refresh]);
  function navigate(next?:Query) {
    setPage(undefined);
    setQuery(next);
  }
  const title=t("personalInbox.conversations")+" · "+t("devicesPage.kind.desktop")+" / "+t("devicesPage.kind.phone");
  return <SettingsGroup label={t("devicesPage.kind.cloud")} block="activity">
    <SettingsRows>
      {!query ? <SettingsLinkRow title={title} onClick={()=>navigate({})}/> : <>
        <div className="flex min-h-11 items-center justify-between gap-2 px-3">
          <button className="settings-quiet" type="button" onClick={()=>navigate(query.thread ? {} : undefined)} title={t("rail.back")}><ActionIcon label={t("rail.back")} name="ArrowLeft" /></button>
          <span dir="auto" className="min-w-0 truncate text-sm font-medium">{query.thread ? threadTitle : title}</span>
          <button className="settings-quiet" type="button" onClick={()=>navigate(query.thread ? {thread:query.thread} : {})} title={t("planUsage.refresh")}><ActionIcon label={t("planUsage.refresh")} name="RefreshCw" /></button>
        </div>
        {page===null ? <p role="alert" className="px-4 py-3">{t("settings.account.connectionFailed")}</p> : !page ? "…" : <>
          {page.threads?.length===0 && <p className="px-4 py-3">{t("sidebar.preview.noMessages")}</p>}
          {page.threads?.map(row=><SettingsLinkRow key={row.id} title={row.title} onClick={()=>{setThreadTitle(row.title);navigate({thread:row.id});}}/>)}
          {page.before && <button className="settings-quiet" type="button" onClick={()=>navigate({...query,before:page.before})}>{t("chat.loadEarlier")}</button>}
          {page.messages?.map(line=><div key={line.id} className="grid min-w-0 gap-1 px-4 py-3">
            <div className="text-xs text-ink-secondary">{line.role==="user"?t("chat.you"):line.name||"StartupBot"} · {new Date(line.at).toLocaleString()}</div>
            <div dir="auto" className="min-w-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{line.text}</div>
          </div>)}
        </>}
        {query.thread && <AccountReply key={query.thread} thread={query.thread}
          personal={page?.personal} last={query.before ? undefined : page?.messages?.at(-1)?.id.replace(/-answer$/, "")}
          reload={()=>setRefresh(value=>value+1)}/>}
      </>}
    </SettingsRows>
  </SettingsGroup>;
}

function AccountReply({thread,last,personal,reload}:{thread:string;last?:string;personal?:boolean;reload:()=>void}) {
  const [prompt,setPrompt]=useState("");
  const [sending,setSending]=useState(false);
  const [failure,setFailure]=useState("");
  const pending=useRef<{id:string;prompt:string;last:string} | null>(null);
  const locked=useRef(false);
  if (!last) return null;
  if (personal) return <p className="px-4 py-3 text-sm">{t("native.accountChat.opening")}</p>;
  const tooLong=new TextEncoder().encode(prompt).length>8192;
  async function send() {
    if (!last || locked.current || !prompt.trim() || tooLong) return;
    locked.current=true;
    setSending(true);
    setFailure("");
    try {
      if (pending.current?.prompt!==prompt) pending.current={id:randomUuid(),prompt,last};
      const result=await api<{ok:boolean}>("/api/account-history",{
        method:"POST",body:JSON.stringify({...pending.current,thread,consent:true}),
      });
      if (!result.ok) throw Error();
      pending.current=null;
      setPrompt("");
      reload();
    } catch (error) {
      const status=error instanceof ApiError ? error.status : 0;
      if (status===409) pending.current=null;
      setFailure(status===402 ? t("native.accountChat.balance") : status===409
        ? t("native.accountChat.conflict") : t("native.accountChat.uncertain"));
    } finally {
      locked.current=false;
      setSending(false);
    }
  }
  return <form className="grid min-w-0 gap-2 px-4 py-3" onSubmit={event=>{event.preventDefault();void send();}}>
    <textarea dir="auto" rows={2} aria-label={t("native.accountChat.send")} disabled={sending}
      className="w-full resize-y rounded-xl border bg-transparent p-3 text-base" value={prompt}
      onChange={event=>{setPrompt(event.target.value);setFailure("");}}/>
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1 shrink-0" type="checkbox" required disabled={sending}/>
      {t("native.accountChat.terms")}
    </label>
    {(tooLong || failure) && <p role="alert">{tooLong?t("native.accountChat.tooLong"):failure}</p>}
    <button className="settings-quiet min-h-11 justify-self-end" type="submit" disabled={sending || tooLong || !prompt.trim()}>
      {sending?t("native.accountChat.sending"):t("native.accountChat.allowAndSend")}
    </button>
  </form>;
}
