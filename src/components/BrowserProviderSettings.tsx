import { BrowserBilling } from "./BrowserBilling";
import {BrowserModelRoutes} from "./BrowserModelRoutes";
import {BrowserVoiceSettings} from "./BrowserVoice";
import {BrowserMedia} from "./BrowserMedia";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { activeLocale, modelScopeLabel, t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { api } from "@/state/api";
import type { Bot, BotAnnouncement, InstanceInfo } from "@/state/store";
import { useStoreActions, useStoreSelector } from "@/state/store-select";
import providers from "../../shared/browser-providers.json";
import { ConnectModel } from "./BrowserAccount";
import { PresetProviderMark, ProviderMark } from "./ProviderIcons";
import { ProviderSettingsRow } from "./ProviderSettingsRow";
import { Select } from "./Select";
import { SettingsFoldRow, SettingsGroup, SettingsLook, SettingsRows } from "./SettingsPrimitives";

type Provider = (typeof providers)[number];
const vi = () => activeLocale()==="vi";

// Credential writes rotate the HttpOnly session. Keep the same user's view,
// but never let an old tab submit a message under a replacement credential.
function returnToAI(id: string, connected=true) {
  try {
    localStorage.setItem("startupbot.web.session",id);
    if (connected) sessionStorage.setItem("startupbot.returnToAI","1");
  } catch { /* A reload still binds the new session with storage disabled. */ }
  location.replace(connected ? "/" : "/connect");
}

function BotModel({ bot, bots, changeBot, instances }: {
  bot: Bot; bots: Bot[]; changeBot(id: string): void; instances: InstanceInfo[];
}) {
  const { dispatch, flushBotPatches } = useStoreActions();
  const task=bot.tasks?.find(item=>item.threadId===bot.threadId);
  const [threadOnly,setThreadOnly]=useState(task?.followsBotModel===false);
  const [pending,setPending]=useState("");
  const [state,setState]=useState<"idle"|"busy"|"saved"|"failed">("idle");
  const selected=(threadOnly && task?.modelSelection) || bot.modelSelection;
  const current=selected.instanceId+":"+selected.model;
  const value=pending || current;
  const instance=instances.find(i=>value.startsWith(i.instanceId+":"));
  const option=instance?.models.options.find(o=>instance.instanceId+":"+o.id===value);
  const scope=threadOnly && task ? t("memoryPage.thisThread")+" · "+task.title : modelScopeLabel("model.section.default");
  const modelName=instance && option ? instance.displayName+" · "+(option.label || option.id) : value+" · "+t("model.simple.unavailable");
  const [nextLevel,changeLevel]=useState<string>();
  const levels=option?.effortLevels??[];
  const level=nextLevel ?? (value===current?selected.effort:"") ?? "";
  const unchanged=value===current && level===(selected.effort??"");
  const changeProvider=instance && selected.instanceId!==instance.instanceId;
  const busy=state==="busy";
  const search={label:t("model.search"), empty:t("model.simple.noModels"), terms:new Map<string, string[]>()};
  const botPicker=bots.length>1 && <Select aria-label={t("usage.history.byBot")} value={bot.id} disabled={busy}
    onChange={e=>changeBot(e.target.value)} className="flex-1 min-w-0">
    {bots.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
  </Select>;
  // The incoming conversation is already visible. Do not offer edits for the
  // outgoing snapshot while we wait for the actual pin and busy state.
  if (bot.switchingTo) return <SettingsGroup block="ai-model" label={t("model.simple.botsModel",{name:bot.name})}>
    <SettingsRows>
      <div className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-3">
        <SettingsLook.Provider value={false}>{botPicker}</SettingsLook.Provider>
        <p role="status" className="text-sm text-ink-secondary">{t("botOverview.loading")}</p>
      </div>
    </SettingsRows>
  </SettingsGroup>;
  async function save() {
    if (!instance || !option || busy || unchanged || bot.busy || (threadOnly && !task)) return;
    setState("busy");
    try {
      await flushBotPatches(bot.id);
      const suffix=threadOnly ? "/tasks/"+encodeURIComponent(bot.threadId) : "";
      const {bot:updated}=await api<{bot:BotAnnouncement}>("/api/bots/"+encodeURIComponent(bot.id)+suffix,{
        method:"PATCH", body:JSON.stringify({modelSelection:{instanceId:instance.instanceId,model:option.id,...(level&&{effort:level})}})
      });
      dispatch({type:"botPatched",bot:updated});
      setPending("");changeLevel(undefined);
      setState("saved");
    } catch {setState("failed");}
  }
  return <SettingsGroup block="ai-model" label={t("model.simple.botsModel",{name:bot.name})}>
    <SettingsRows>
      <div className="grid min-w-0 gap-3 px-4 py-3">
        <SettingsLook.Provider value={false}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {botPicker}
          {task && <Select aria-label={scope} data-model-scope="" className="flex-1 min-w-0"
            value={threadOnly?"thread":"bot"} disabled={busy}
            onChange={e=>{setThreadOnly(e.target.value==="thread");setPending("");changeLevel(undefined);setState("idle");}}>
            <option value="bot">{modelScopeLabel("model.section.default")}</option>
            <option value="thread">{t("memoryPage.thisThread")} · {task.title}</option>
          </Select>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Select aria-label={[scope, t("model.simple.model"), modelName].join(" · ")} data-web-model="" search={search} dir="ltr" className="flex-1 min-w-0" disabled={busy}
            value={value} onChange={e=>{setPending(e.target.value);changeLevel(undefined);setState("idle");}}>
            {!option && <option disabled value={value}>{modelName}</option>}
            {instances.map(i=><optgroup key={i.instanceId} label={i.displayName}>
              {i.models.options.map(o=><option key={o.id} value={i.instanceId+":"+o.id}>{i.displayName} · {o.label || o.id}</option>)}
            </optgroup>)}
          </Select>
          {levels.length>0 && <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            {t("model.effort.label")}
            <span className="relative inline-flex min-w-0">
            <Select native size="lg" data-web-effort="" className="w-full max-w-full"
              disabled={busy} value={level} onChange={e=>{changeLevel(e.target.value);setState("idle");}}>
              <option value="">{t("model.effort.default")}</option>
              {levels.map(l=><option key={l} value={l}>{t(`model.effort.${l}` as Parameters<typeof t>[0])}</option>)}
            </Select>
            </span>
          </label>}
          <button type="button" data-model-save="" className="ui-button ui-button-lg min-h-10" onClick={()=>void save()}
             disabled={!option || busy || unchanged || bot.busy || (threadOnly && !task)}>{busy?"…":t("common.save")}</button>
        </div>
        </SettingsLook.Provider>
        {instance && <div className="flex flex-wrap items-center justify-between gap-x-3">
          <BrowserBilling key={instance.instanceId} id={instance.instanceId}/>
          {instance.models.options[0] && instance.models.options[0].id!==option?.id &&
            <button data-web-best="" type="button" disabled={busy} className="min-h-10 break-all text-[13px] text-accent hover:underline"
              onClick={()=>{setPending(instance.instanceId+":"+instance.models.options[0].id);changeLevel(undefined);setState("idle");}}>
              {vi()?"Đề xuất":"Recommended"} · <bdi>{instance.models.options[0].id}</bdi>
            </button>}
        </div>}
        {!threadOnly && unchanged && <BrowserModelRoutes bot={bot} onStart={()=>setState("idle")}/>}
        {changeProvider && <p className="text-[13px] text-ink-secondary"><bdi>{instance.displayName}</bdi> · {t("browserAI.context")}</p>}
        {state==="saved" && <p role="status" className="text-[13px] text-ink-secondary">{t("common.saved")}</p>}
        {state==="failed" && <p role="alert" className="text-[13px] text-danger">{t("settings.features.error")}</p>}
      </div>
    </SettingsRows>
  </SettingsGroup>;
}

function Connection({ choice, current, close }: {choice:Provider;current?: InstanceInfo;close():void}) {
  const [edit,setEdit]=useState<"another"|"replace"|null>(null);
  const [slots,setSlots]=useState<{active:number;others:number[]}>();
  const connected=!!current;
  useEffect(()=>{
    if(!connected)return;
    let live=true;
    void serverFetch("/api/web/keys").then(r=>r.ok?r.json():[]).then(list=>{
      if(live)setSlots(list.find((p:{id:string})=>p.id===choice.id));
    }).catch(()=>{if(live)setFailed(true);});
    return ()=>{live=false;};
  },[choice.id,connected]);
  const [remove,setRemove]=useState(false);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const {refreshModels}=useStoreActions();
  if (!current || edit) return <ConnectModel choice={choice} manage={current?edit??"replace":"add"}
    beforeOpen={returnToAI} cancel={()=>current?setEdit(null):close()}/>;
  const run=async (fn:()=>Promise<void>)=>{
    if (busy) return;
    setFailed(false);setBusy(true);
    try {await fn();} catch {setFailed(true);} finally {setBusy(false);}
  };
  async function selectKey(manage:"activate"|"forget",slot:number){
    if(manage==="forget"&&!window.confirm(t("browserNotice.forget",{slot})))return;
    const r=await serverFetch("/api/web/provider",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({provider:choice.id,manage,slot})});
    if(!r.ok)throw Error();
    returnToAI((await r.json()).id);
  }
  async function disconnect(){
    const r=await serverFetch("/api/web/provider?provider="+encodeURIComponent(choice.id),{method:"DELETE"});
    if (!r.ok) throw Error();
    const result=await r.json();
    returnToAI(result.id,result.connected);
  }
  return <div className="grid gap-2 text-sm">
    <p className="break-words text-ink-secondary">{choice.service} · {t("apiInstances.key")}</p>
    {!remove && <BrowserBilling key={choice.id} id={choice.id}/>}
    {slots && !remove && <div data-session-keys="" className="grid gap-2">
      <p>{t("browserNotice.active")} · {slots.active}</p>
      {slots.others.map(n=><div className="flex flex-wrap gap-2" key={n}>
        <button type="button" className="ui-button" disabled={busy} data-use-key={n} onClick={()=>void run(()=>selectKey("activate",n))}>{vi()?"Dùng khóa":"Use key"} {n}</button>
        <button type="button" className="settings-quiet" disabled={busy} data-forget-key={n} onClick={()=>void run(()=>selectKey("forget",n))}>{t("keys.removeKey")} {n}</button>
      </div>)}
    </div>}
    {remove && !!slots?.others.length && <p>{t("browserNotice.allKeys")}</p>}
    {remove && <p>{t("browserNotice.disconnect")}</p>}
    <div className="flex flex-wrap gap-2">
      {remove ? <>
        <button type="button" className="ui-button" disabled={busy} onClick={()=>setRemove(false)}>{t("common.cancel")}</button>
        <button type="button" data-confirm-remove="" className="ui-button text-danger" disabled={busy} onClick={()=>void run(disconnect)}>{t("keys.removeKey")}</button>
      </> : <>
        <button type="button" className="ui-button" disabled={busy} onClick={()=>void run(()=>refreshModels(choice.id))}>{busy?"…":t("model.refreshTitle")}</button>
        {slots && slots.others.length<2 && <button data-another-key="" type="button" className="ui-button" disabled={busy} onClick={()=>setEdit("another")}>{vi()?"Thêm khóa":"Add another key"}</button>}
        <button type="button" className="ui-button" disabled={busy} onClick={()=>setEdit("replace")}>{t("engineSetup.apiKey.change")}</button>
        <button type="button" className="ui-button text-danger" disabled={busy} onClick={()=>setRemove(true)}>{t("keys.removeKey")}</button>
      </>}
    </div>
    {failed && <p role="alert" className="text-danger">{t("settings.account.connectionFailed")}</p>}
  </div>;
}

export function ProviderSettings({vault=false}:{vault?:boolean}={}) {
  const instances=useStoreSelector(s=>s.instances);
  const bots=useStoreSelector(s=>s.bots).filter(b=>!b.hidden && !("archivedAt" in b && b.archivedAt));
  const selected=useStoreSelector(s=>s.selectedId);
  const [botId,changeBot]=useState(selected);
  const bot=bots.find(b=>b.id===botId)??bots[0];
  const [opened,setOpened]=useState("");
  const [more,setMore]=useState(false);
  const [refresh,setRefresh]=useState<"idle"|"busy"|"failed">("idle");
  const {refreshInstances}=useStoreActions();
  const connected=(p:Provider)=>instances.find(i=>i.instanceId===p.id);
  const featured=providers.filter(p=>connected(p)||["anthropic","openai","gemini","grok","openrouter"].includes(p.id));
  const rest=providers.filter(p=>!featured.includes(p));
  const row=(p:Provider,compact=false)=>{
    const current=connected(p), open=p.id===opened;
    const preset=p.id==="openrouter"?"openrouter":p.id==="gemini"?"google":p.id==="glm"?"zai":null;
    return <ProviderSettingsRow key={p.id} id={p.id} ready={!!current} compact={compact} open={open}
      onToggle={()=>setOpened(open?"":p.id)} name={p.id==="openai"?"OpenAI · ChatGPT":p.name}
      mark={preset?<PresetProviderMark preset={preset} size={18}/>:<ProviderMark driverKind={p.driver} size={18}/>}
      status={current ? {tone:"success",text:t("keys.connected")+" · "+t("model.allModels",{count:current.models.options.length})}
        : {tone:null,text:t("settings.ai.notSetUp")+" · "+(p.id==="openrouter"?"OAuth / ":"")+t("apiInstances.key")}}>
      <Connection choice={p} current={current} close={()=>setOpened("")}/>
    </ProviderSettingsRow>;
  };
  return <>
    {!vault && bot && <BotModel key={JSON.stringify([bot.id,bot.threadId])} bot={bot} bots={bots} changeBot={changeBot} instances={instances}/>}
    <SettingsGroup block="providers" label={t("settings.ai.providers")} actions={
      <button type="button" className="settings-quiet flex items-center gap-1.5" disabled={refresh==="busy"} onClick={async()=>{
        setRefresh("busy");
        try {await refreshInstances({reportErrors:true});setRefresh("idle");} catch {setRefresh("failed");}
      }} title={t("planUsage.refresh")} data-compact-action=""><RefreshCw size={14} className={refresh==="busy"?"animate-spin":""} aria-hidden="true" /><span className="sr-only">{t("planUsage.refresh")}</span></button>}>
      {refresh==="failed" && <p role="alert" className="text-sm text-danger">{t("settings.account.connectionFailed")}</p>}
      <SettingsRows icons>
        {featured.filter(connected).map(p=>row(p))}
        {!vault && featured.filter(p=>!connected(p)).map(p=>row(p))}
        {!vault && rest.length>0 && <SettingsFoldRow id="ai-more" title={t("settings.ai.moreProviders")} value={String(rest.length)} open={more}
          leading={<span aria-hidden="true"/>} onToggle={()=>setMore(!more)}>
          {rest.map(p=>row(p,true))}
        </SettingsFoldRow>}
      </SettingsRows>
    </SettingsGroup>
    {!vault && <BrowserVoiceSettings/>}
    {!vault && <BrowserMedia providers={instances.map(i=>i.instanceId)} connect={id=>{
      setOpened(id);
      requestAnimationFrame(()=>document.querySelector('[data-settings-block="providers"] form input[name="apiKey"]')?.scrollIntoView({block:"center"}));
    }}/>}
  </>;
}
