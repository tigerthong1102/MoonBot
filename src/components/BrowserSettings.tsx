import { ActionIcon } from "@/components/ActionIcon";
import { StartupBotPlan } from "./StartupBotPlan";
import { BrowserBusinessReports } from "./automations/BrowserBusinessReports";
import { Select } from "./Select";
import { DesktopInstallers } from "./BrowserDownloads";
import { useEffect, useRef, useState } from "react";
import { activeLocale, t } from "@/lib/i18n";
import { api } from "@/state/api";
import { BrowserChatMeter } from "./BrowserChatMeter";
import { usageBotNames } from "@/lib/usage-bot-names";
import { currentTaskBot } from "@/state/current-task-bot";
import { newChatBot } from "@/state/new-chat";
import { useStoreSelector } from "@/state/store-select";
import { SettingRow, SettingsGroup, SettingsRows } from "./SettingsPrimitives";
import { useSettingsShell } from "./settings/settings-shell";
import type { SettingsPageId } from "./settings/settings-index";
import { WebProfile, WebDevices, WebBrowser, WebPrivacy, copy } from "./BrowserWorkspaceSettings";
import { WebData, WebTransfer } from "./BrowserDataSettings";
import { ProviderSettings } from "./BrowserProviderSettings";
import { ToolPage, ToolPageHeader, TOOL_PAGE_TITLE } from "./ToolPageShell";

const vi = () => activeLocale() === "vi";
const desktopNote = () => vi()
  ? "Tính năng này cần ứng dụng StartupBot trên máy tính."
  : "This feature requires the StartupBot desktop app.";
type Row = {provider:string;model:string;messages:number;input:number;output:number;measured:number;priced?:number;nanos?:number};
const usd=(nanos:number)=>new Intl.NumberFormat(activeLocale().replace("_","-"),{style:"currency",currency:"USD",currencyDisplay:"code",maximumFractionDigits:9}).format(nanos/1e9);
function ConnectedUsage(){
  const instances=useStoreSelector(s=>s.instances).filter(i=>
    i.snapshot.state==="available" && i.snapshot.authenticated===true && !i.snapshot.chatgptPlan);
  const selection=useStoreSelector(state=>{
    const bot=state.bots.find(b=>b.id===state.selectedId && !b.hidden);
    if(!bot)return;
    return state.newChat?.botId===bot.id ? newChatBot(bot,state.newChat).modelSelection
      : currentTaskBot(bot,bot.switchingTo ?? bot.threadId).modelSelection;
  });
  if(!instances.length)return null;
  return <SettingsGroup block="connected-usage" label={t("usage.web.connectedKeys")}>
    <p className="mb-2 text-sm leading-5 text-ink-secondary">{t("usage.web.scope")}</p>
    <SettingsRows>{instances.map(i=><div className="min-w-0 py-2" key={i.instanceId}>
      <strong className="px-3 text-sm">{i.displayName}</strong>
      <BrowserChatMeter settings id={i.instanceId} model={selection?.instanceId===i.instanceId ? selection.model : i.models.default}/>
    </div>)}</SettingsRows>
  </SettingsGroup>;
}
function periodQuery(period:string){
  if(period==="all")return "";
  const now=new Date(),y=now.getFullYear(),m=now.getMonth(),d=now.getDate();
  const from=period==="previous"?new Date(y,m-1,1):period==="month"?new Date(y,m,1):new Date(y,m,d+1-Number(period));
  const until=period==="previous"?new Date(y,m,1):new Date(y,m,d+1);
  return "?from="+from.getTime()+"&until="+until.getTime();
}
export function BrowserUsage({botId}:{botId?:string}) {
  const [seq,refresh]=useState(0);
  const [period,changePeriod]=useState("all");
  const roster=useStoreSelector(state=>state.bots);
  const names=usageBotNames(roster);
  const bots=roster.filter(bot=>names.has(bot.id));
  const [selected,select]=useState("");
  const scope=botId ?? (bots.some(bot=>bot.id===selected)?selected:"");
  const [report,setReport]=useState<{scope:string;period:string;seq:number;rows:Row[]|null}>();
  const usage=report?.scope===scope && report.period===period && report.seq===seq ? report.rows : undefined;
  useEffect(()=>{
    let live=true;
    const query=new URLSearchParams(periodQuery(period));
    if(scope)query.set("bot",scope);
    function update(rows:Row[]|null) { if(live)setReport({scope,period,seq,rows}); }
    void api<{rows:Row[]}>("/api/web/usage"+(query.size?"?"+query:"")).then(r=>update(r.rows),()=>update(null));
    return ()=>{live=false;};
  },[period,scope,seq]);
  const [filter,setFilter]=useState("");
  const rows=(usage??[]).filter(row=>[row.provider,row.model].some(v=>v.toLowerCase().includes(filter.trim().toLowerCase())));
  const total=rows.reduce((v,r)=>v+r.input+r.output,0);
  const measured=rows.reduce((v,r)=>v+r.measured,0);
  const priced=rows.reduce((v,r)=>v+(r.priced??0),0);
  const messages=rows.reduce((v,r)=>v+r.messages,0);
  const cost=rows.reduce((v,r)=>v+(r.nanos??0),0);
  function csv(){
    const tokenCell=(row:Row,count:number)=>!row.measured?"":row.measured<row.messages?"≥"+count:count;
    const cell=(s:string)=>'"'+s.replace(/^([\s=+@-])/,"'$1").replaceAll('"','""')+'"';
    const body=["Provider,Model,Replies,Measured replies,Input tokens,Output tokens,Priced replies,USD,Cost basis",...rows.map(r=>[
      cell(r.provider),cell(r.model),r.messages,r.measured,tokenCell(r,r.input),tokenCell(r,r.output),
      r.priced??0,r.priced?((r.nanos??0)/1e9).toFixed(9):"",r.priced?(r.provider==="openai"?"estimate":"reported"):""
    ].join(","))].join("\r\n");
    const url=URL.createObjectURL(new Blob([body],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download="startupbot-usage.csv";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  return <>{!botId && <StartupBotPlan detail/>}<SettingsGroup block="summary" label={"StartupBot · "+t("usage.web.history")} actions={rows.length>0 &&
    <button type="button" data-usage-export="" className="settings-quiet max-md:min-h-11 touch:min-h-11" onClick={csv}>{t("attach.download")+" CSV"}</button>}>
    <p className="mb-3 text-sm leading-5 text-ink-secondary">{vi() ?
      "Tính theo phản hồi còn trong lịch sử. Chỉ đếm token khi nhà cung cấp trả số liệu. Xem hóa đơn của nhà cung cấp để biết chi phí thực." :
      "Based on replies still in your history. Token counts cover replies with provider usage data. Check your provider’s invoice for charges."}</p>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 max-md:[&_select]:min-h-11 touch:[&_select]:min-h-11">
    {!botId && bots.length>0 && <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm">
      {t("usage.history.byBot")}
      <Select native size="lg" data-usage-agent="" value={scope} className="w-full max-w-full"
        onChange={e=>{select(e.target.value);setFilter("");}}>
        <option value="">{t("usage.allBots")}</option>
        {bots.map(bot=><option key={bot.id} value={bot.id}>{names.get(bot.id)}</option>)}
      </Select>
    </label>}
    <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      {t("usage.history.period")}
      <Select native size="lg" data-usage-period="" value={period} onChange={e=>{changePeriod(e.target.value);}}
        className="w-full max-w-full">
        <option value="all">{t("native.accountChat.reportLifetime")}</option>
        <option value="1">{t("usage.page.today")}</option>
        <option value="7">{t("usage.page.week")}</option>
        <option value="month">{t("usage.history.thisMonth")}</option>
        <option value="previous">{t("usage.history.lastMonth")}</option>
        <option value="30">{t("usage.history.last30Days")}</option>
        <option value="90">{t("usage.history.last90Days")}</option>
      </Select>
    </label>
    <button type="button" className="settings-quiet min-h-10 min-w-11 max-md:min-h-11 touch:min-h-11" onClick={()=>{refresh(n=>n+1);}} title={t("planUsage.refresh")}><ActionIcon label={t("planUsage.refresh")} name="RefreshCw" /></button>
    </div>
    {usage===null ? <p role="alert">{t("settings.account.connectionFailed")}</p> : !usage ? "…" : usage.length===0 ?
      <p>{vi()?"Chưa có phản hồi trong khoảng thời gian này.":"No replies in this period."}</p> :
      <div className="grid min-w-0 gap-3">
        <p className="text-sm" role="status">{rows.length ? <>
          {measured>0 ? t("chat.usage.tokens",{tokens:(measured<messages?"≥ ":"")+total.toLocaleString()}) : "—"}
          {" · "}{t("usage.web.measured")} {measured}/{messages}
        </> : t("model.simple.noModels")}</p>
        {messages>0 && <p data-usage-cost="" className="text-sm">
          {priced>0 && <strong>{copy("Estimated cost","Chi phí ước tính")} · <bdi>{usd(cost)}</bdi> · {priced}/{messages}</strong>}
          {priced<messages && <span className="block text-ink-secondary">{copy("Replies without a price","Phản hồi chưa có giá")} · {messages-priced}</span>}
        </p>}
        <input type="search" aria-label={t("model.search")} className="h-10 max-md:h-11 touch:h-11 min-w-0 rounded-lg border border-hairline bg-inset px-3 text-sm" placeholder={t("model.search")} value={filter} onChange={e=>setFilter(e.target.value)}/>
        <SettingsRows>{rows.map(r=><SettingRow key={r.provider+"/"+r.model} title={r.model} subtitle={r.provider+" · "+r.messages+(vi()?" phản hồi":r.messages===1?" reply":" replies")}>
        <div className="min-w-0 text-end text-sm [overflow-wrap:anywhere]">
        {!!r.priced && <div>{r.provider==="openai"?copy("Estimate","Ước tính"):copy("Reported cost","Phí hãng báo")} · <bdi>{usd(r.nanos??0)}</bdi> ({r.priced}/{r.messages})</div>}
        {r.measured>0 ? <span className="text-end text-sm">{t("chat.usage.tokens",{tokens:(r.measured<r.messages?"≥ ":"")+(r.input+r.output).toLocaleString()})}<br/>{t("usage.web.input")} {r.measured<r.messages && "≥ "}{r.input.toLocaleString()} · {t("usage.web.output")} {r.measured<r.messages && "≥ "}{r.output.toLocaleString()} · {r.measured}/{r.messages}</span> : "—"}
      </div></SettingRow>)}</SettingsRows></div>}
  </SettingsGroup>{!botId && <ConnectedUsage/>}</>;
}
export function BrowserSettings({page}:{page:SettingsPageId}) {
  const {go}=useSettingsShell();
  if(page==="ai") return <ProviderSettings/>;
  if(page==="usage") return <BrowserUsage/>;
  if(page==="transfer") return <WebTransfer/>;
  if(page==="devices") return <WebDevices/>;
  if(page==="bots") return <WebProfile/>;
  if(page==="desktops") return <WebBrowser/>;
  if(page==="privacy") return <WebPrivacy/>;
  if(page==="data") return <WebData/>;
  if(page==="vault") return <div data-settings-block="saved" className="grid min-w-0 gap-4">
    <p className="text-sm leading-5 text-ink-secondary">{t("browserNotice.vault")}</p>
    <ProviderSettings vault/>
    <button type="button" className="ui-button ui-button-lg justify-self-start" onClick={()=>go("ai","providers")}>{t("model.simple.manage")}</button>
  </div>;
  return <SettingsGroup block="desktop"><p className="mb-3 text-sm">{desktopNote()}</p><DesktopInstallers/></SettingsGroup>;
}
export function BrowserDesktopTool({automation,onBack}:{automation?:boolean;onBack:()=>void}) {
  const back=useRef<HTMLButtonElement>(null);
  const title=t(automation?"automations.title":"publishedApps.title");
  return <ToolPage label={title}>
    <ToolPageHeader backLabel={t("automations.back")} onBack={onBack} backRef={back}>
      <h1 className={TOOL_PAGE_TITLE}>{title}</h1>
    </ToolPageHeader>
    <div className="mx-auto w-full max-w-2xl overflow-y-auto px-4 py-8 sm:px-6">
      {automation && <BrowserBusinessReports />}
      <p className="mb-4 text-sm leading-6">{automation ? (vi()
        ? "Bạn có thể lưu lịch báo cáo ở trạng thái tạm dừng trên web. Công việc nền cần ứng dụng máy tính."
        : "You can save paused reports here. Background jobs require the desktop app.") : desktopNote()}</p>
      <DesktopInstallers/>
    </div>
  </ToolPage>;
}
type WebSkill = {
  id:string; name:string; description:string; enabled:boolean;
  assignedBots:{id:string}[];
};

export function BrowserBotSkills({botId}:{botId:string}) {
  const [items,setItems]=useState<WebSkill[]>([]);
  const [search,setSearch]=useState("");
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  useEffect(()=>{
    let current=true;
    void api<{skills:WebSkill[]}>("/api/workspace-skills").then(result=>{
      if(current) setItems(result.skills);
    },()=>{if(current)setError(t("skills.error.loadLearned"));})
      .finally(()=>{if(current)setBusy(false);});
    return ()=>{ current=false; };
  },[botId]);
  const toggle=async (s:WebSkill,enabled:boolean)=>{
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result=await api<{skill:WebSkill}>("/api/workspace-skills/item/"+encodeURIComponent(s.id),{
        method:"PATCH",body:JSON.stringify({botToggle:{botId,enabled}})
      });
      setItems(items=>items.map(item=>item.id===result.skill.id?result.skill:item));
    } catch {
      setError(t("settings.features.error"));
    } finally { setBusy(false); }
  };
  const q=search.trim().toLowerCase();
  const visible=items.filter(s=>(s.name+" "+s.description).toLowerCase().includes(q));
  return <div className="min-w-0 space-y-3">
    <p className="text-sm leading-5 text-ink-secondary">{vi() ?
      "Bật kỹ năng cho bot này, rồi gõ / trong chat. Bản web dùng hướng dẫn dạng văn bản. Các thao tác chạy lệnh hoặc xử lý tệp trên máy cần ứng dụng máy tính." :
      "Enable a skill for this bot, then type / in chat. The web app uses text instructions. Running commands or working with local files requires the desktop app."}</p>
    <input type="search" value={search} onChange={e=>setSearch(e.target.value)}
      aria-label={t("skillsFinder.searchPlaceholder")} placeholder={t("skillsFinder.searchPlaceholder")}
      className="w-full rounded-xl border border-hairline bg-inset px-3 py-2 text-base text-ink" />
    {error && <p role="alert" className="text-danger">{error}</p>}
    <div role="status" className="text-xs text-ink-secondary">{busy?"…":visible.length+" / "+items.length}</div>
    <div className="max-h-[46dvh] overflow-y-auto overscroll-contain">
      {visible.map(s=>{
        const active=s.enabled && s.assignedBots.some(b=>b.id===botId);
        return <div key={s.id} className="flex min-h-12 items-start gap-2 border-b border-hairline/40 py-2">
          <details className="min-w-0 flex-1 text-sm">
            <summary className="cursor-pointer break-words py-2 font-medium" dir="ltr">{s.name}</summary>
            <p className="text-ink-secondary" dir="auto">{s.description}</p>
          </details>
          <button type="button" role="switch" aria-label={s.name} aria-checked={active} disabled={busy}
            onClick={()=>void toggle(s,!active)} className="grid size-11 shrink-0 place-items-center rounded-lg">
            <span dir="ltr" className={"block w-10 rounded-full p-0.5 "+(active?"bg-accent":"bg-ink/20")}>
              <span className={"block size-5 rounded-full bg-white shadow-sm "+(active?"translate-x-4":"")}/>
            </span>
          </button>
        </div>;
      })}
    </div>
  </div>;
}
