import {voiceOptions} from "@/lib/browser-voice";
import { notifyReferencePermissionChange } from "@/lib/browser-reference-permission";
import type { CLOUD_SWATCH_LABEL } from "@/lib/cloud-extra";
import { SwatchRadios } from "./SwatchRadios";
import { useEffect, useRef, useState } from "react";
import { activeLocale, t } from "@/lib/i18n";
import { suggestedPlatform } from "@/lib/browser-download";
import { api, type ConfigStatus } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { SettingsGroup, SettingsRows, SettingRow, SettingsField, SETTINGS_INPUT, SettingsLinkRow, Switch } from "./SettingsPrimitives";
import { useSettingsShell } from "./settings/settings-shell";
import { useYou } from "./settings/account-summary";

import { LanguageRow, SendKeyRow, NewBotEffortRow } from "./AppSettingsRows";
import { NotificationRows } from "./NotificationSettingsRows";

export const copy=(english:string,vietnamese:string)=>activeLocale()==="vi"?vietnamese:english;
const accountURL="https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account";
type Flag="includeHistory"|"includeNotes"|"includeProfile";
export type WebSettings=Partial<Record<Flag,boolean>> & {accent?:string;day?:string;night?:string;sidebarSwatch?:keyof typeof CLOUD_SWATCH_LABEL;sidebarPicture?:string;name?:string;avatarUrl?:string;aboutMe?:string;newInstructions?:string};
const field=SETTINGS_INPUT+" min-h-10 max-sm:text-base";
function usePreferences(){
  const config=useStoreSelector(s=>s.config) as (ConfigStatus & {webSettings?:WebSettings}) | null;
  const dispatch=useStoreDispatch();
  const [state,change]=useState<"busy"|"saved"|"failed"|"idle">("idle");
  async function save(webSettings:WebSettings,everyBotRules?:string){
    change("busy");
    try {
      const config=await api<ConfigStatus>("/api/config",{method:"PATCH",body:JSON.stringify({webSettings,everyBotRules})});
      dispatch({type:"configStatus",config});
      if ("includeNotes" in webSettings || "includeProfile" in webSettings) notifyReferencePermissionChange();
      change("saved");return true;
    }catch{change("failed");return false;}
  }
  const status=state==="failed"?<p role="alert" className="text-danger">{t("settings.features.error")}</p>:
    <p role="status" className="text-sm text-ink-secondary">{state==="saved"?t("common.saved"):state==="busy"?"…":""}</p>;
  return {config,prefs:config?.webSettings??{},save,busy:state==="busy",reset:()=>change("idle"),status};
}

export function WebSidebarLook(){
  const {save,busy,status,prefs}=usePreferences();
  const file=useRef<HTMLInputElement>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState(false);
  const label=t("placeLook.sidebarColor");
  const src=prefs.sidebarPicture;
  return <>
    <SettingRow title={label}>
      <SwatchRadios none offset="menu" label={label} value={prefs.sidebarSwatch??null}
        disabled={busy || loading} onChange={sidebarSwatch=>void save({sidebarSwatch})}/>
    </SettingRow>
    <SettingRow title={t("placeLook.sidebarPicture")} message={error?<p role="alert" className="text-danger">{t("placeLook.imageFailed")}</p>:status}>
      <div className="flex flex-wrap items-center justify-end gap-2" data-web-picture="">
        {src && <img className="h-9 w-14 rounded-lg object-cover" src={src} alt={t("placeLook.currentImage")}/>}
        <button className="ui-button" type="button" disabled={busy || loading} onClick={()=>file.current?.click()}>
          {t(src?"placeLook.changeImage":"placeLook.useImage")}
        </button>
        {src && <button className="ui-button" type="button" disabled={loading || busy}
          onClick={()=>{setError(false);void save({sidebarPicture:""});}}>{t("placeLook.removeImage")}</button>}
        <input ref={file} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={async e=>{
          const selected=e.target.files?.[0];
          if(!selected)return;
          e.target.value="";setLoading(true);setError(false);
          try{await save({sidebarPicture:await webPicture(selected,true)});}
          catch{setError(true);}finally{setLoading(false);}
        }}/>
      </div>
    </SettingRow>
  </>;
}

export async function webPicture(file:File,banner=false) {
  if (!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>8*1024*1024) throw Error();
  const image=await createImageBitmap(file);
  try {
    const side=Math.min(image.width,image.height);
    if (!side || image.width*image.height>32000000) throw Error();
    const canvas=document.createElement("canvas");
    const scale=Math.min(1,520/Math.max(image.width,image.height));
    canvas.width=banner?Math.max(1,Math.round(image.width*scale)):192;
    canvas.height=banner?Math.max(1,Math.round(image.height*scale)):192;
    const ctx=canvas.getContext("2d")!;
    if(banner)ctx.drawImage(image,0,0,canvas.width,canvas.height);
    else ctx.drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,192,192);
    for(const quality of [0.82,0.62,0.42,0.25]){
      const url=canvas.toDataURL("image/jpeg",quality);
      if(url.length<=64000 && url.startsWith("data:image/jpeg;base64,"))return url;
    }
    throw Error();
  }finally{image.close();}
}

export function WebProfile(){
  const dispatch=useStoreDispatch();
  const current=useStoreSelector(s=>s.bots.find(b=>b.id===s.selectedId&&!b.hidden)??s.bots.find(b=>!b.hidden));
  const {go}=useSettingsShell();
  const {config,prefs,save,busy,reset,status}=usePreferences();
  const [photo,setPhoto]=useState(prefs.avatarUrl??"");
  const [loading,setLoading]=useState(false), [invalid,setInvalid]=useState(false);
  const [name,setName]=useState(config?.profile?.name??"");
  const [about,setAbout]=useState(prefs.aboutMe??"");
  const [rules,setRules]=useState(config?.everyBotRules??"");
  const [instructions,setInstructions]=useState(prefs.newInstructions??"");
  const picker=useRef<HTMLInputElement>(null);
  const dirty=name!==(config?.profile?.name??"")||photo!==(prefs.avatarUrl??"")||rules!==(config?.everyBotRules??"")||about!==(prefs.aboutMe??"")||instructions!==(prefs.newInstructions??"");
  return <form data-web-profile="" className="flex min-w-0 flex-col gap-6" onChange={reset} onSubmit={e=>{
    e.preventDefault();
    if(!busy && dirty && !loading) void save({name:name.trim(),aboutMe:about.trim(),newInstructions:instructions.trim(),avatarUrl:photo},rules);
  }}>
    <SettingsGroup label={t("settings.bots.aboutYou")} block="about-you">
      <SettingsRows><fieldset disabled={busy} className="grid min-w-0 gap-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          {photo && <img width={48} height={48} alt="" className="rounded-full" src={photo}/>}
          <input type="file" hidden ref={picker} accept="image/png,image/jpeg,image/webp" onChange={async e=>{
            const file=e.target.files?.[0];e.target.value="";if(!file)return;
            setInvalid(false);setLoading(true);
            try{setPhoto(await webPicture(file));}catch{setInvalid(true);}finally{setLoading(false);}
          }}/>
          <button className="ui-button" type="button" disabled={loading} onClick={()=>picker.current?.click()}>{t(photo?"settings.profile.avatar.change":"settings.profile.avatar.choose")}</button>
          {photo && <button type="button" disabled={loading} className="settings-quiet" onClick={()=>{setPhoto("");setInvalid(false);reset();}}>{t("settings.profile.avatar.remove")}</button>}
          {invalid && <p role="alert" className="text-danger">{t("settings.profile.avatar.saveError")}</p>}
        </div>
        <SettingsField label={t("settings.profile.name")}>
          <input id="profile-name" className={field} maxLength={100} value={name} onChange={e=>setName(e.target.value)}/>
        </SettingsField>
        {config?.profile?.email && <p dir="ltr" className="break-all text-sm text-ink-secondary">{config.profile.email}</p>}
        <SettingsField label={t("settings.profile.aboutMe")} hint={t("browserWorkspace.profile")}>
          <textarea id="web-about" className={field+" min-h-20 py-2"} maxLength={4000} value={about} onChange={e=>setAbout(e.target.value)}/>
        </SettingsField>
        <SettingsField label={t("settings.profile.everyBotRules")}>
          <textarea id="web-rules" className={field+" min-h-20 py-2"} maxLength={8000} value={rules} onChange={e=>setRules(e.target.value)}/>
        </SettingsField>
      </fieldset></SettingsRows>
    </SettingsGroup>
    <SettingsGroup label={t("settings.bots.newBots")} block="new-bots">
      <SettingsRows><div className="p-4">
        <SettingsField label={t("browserWorkspace.defaultRules")} hint={t("browserWorkspace.onlyBlank")}>
          <textarea id="web-instructions" disabled={busy} className={field+" min-h-20 py-2"} maxLength={6000} value={instructions} onChange={e=>setInstructions(e.target.value)}/>
        </SettingsField>
      </div><NewBotEffortRow /></SettingsRows>
    </SettingsGroup>
    <div className="flex items-center justify-end gap-3">{status}<button type="submit" className="ui-button ui-button-primary ui-button-lg" disabled={busy||loading||!dirty}>{t("common.save")}</button></div>
    <SettingsRows>
      {current && <button type="button" className="flex min-h-12 w-full items-center gap-2 px-4 py-2 text-start text-sm hover:bg-menu-hover disabled:opacity-50"
        disabled={busy||dirty||loading} data-bot-memory-link="" onClick={()=>{
          dispatch({type:"toggleAppSettings",open:false});
          dispatch({type:"toggleSettings",open:true,botId:current.id,section:"memory"});
        }}><span>{t("botPanel.tidyMemory")}</span><span className="ms-auto truncate text-ink-secondary">{current.name}</span> ›</button>}
      <SettingsLinkRow title={t("settings.group.ai")} onClick={()=>go("ai","ai-model")}/>
      <SettingsLinkRow title={t("settings.general.privacy")} onClick={()=>go("privacy")}/></SettingsRows>
  </form>;
}

export function WebPrivacy(){
  const {go}=useSettingsShell();
  const {prefs,save,busy,status}=usePreferences();
  const items:[Flag,string,string][]=[
    ["includeHistory",t("browserWorkspace.history"),t("browserWorkspace.historyHint")],
    ["includeNotes",t("browserWorkspace.notes"),t("browserWorkspace.notesHint")],
    ["includeProfile",t("settings.profile.aboutMe"),t("browserWorkspace.profileHint")]
  ];
  return <SettingsGroup label={t("settings.general.privacy")} block="privacy"
    description={t("browserWorkspace.privacy")}>
    <SettingsRows>{items.map(([key,title,subtitle])=><SettingRow key={key} title={title} subtitle={subtitle}>
      <Switch aria-label={title} data-privacy={key} disabled={busy} checked={prefs[key]!==false} onClick={()=>void save({[key]:prefs[key]===false})}/>
    </SettingRow>)}</SettingsRows>
    {status}
    <SettingsRows>
      <SettingsLinkRow title={t("model.simple.manage")} onClick={()=>go("ai","providers")}/>
      <SettingsLinkRow title={t("settings.section.vault")} onClick={()=>go("vault")}/>
      <SettingsLinkRow title={t("settings.page.importExport")} onClick={()=>go("transfer")}/>
    </SettingsRows>
  </SettingsGroup>;
}

export function WebDevices(){
  const {session,profile}=useYou();
  const {go}=useSettingsShell();
  const [expires,setExpires]=useState(0);
  useEffect(()=>{let live=true;void api<{expiresAt:number}>("/api/auth/session").then(x=>{if(live)setExpires(x.expiresAt);},()=>{});return ()=>{live=false;};},[]);
  return <SettingsGroup label={t("settings.page.devices")} block="phones">
    <SettingsRows>
      <SettingRow title={t("settings.page.browser")} subtitle={profile?.email||session?.kind}>{suggestedPlatform(navigator)}</SettingRow>
      {!!expires && <SettingRow title={t("browserWorkspace.expires")}><time className="text-sm" dateTime={new Date(expires).toISOString()}>{new Date(expires).toLocaleString()}</time></SettingRow>}
      <SettingsLinkRow title={t("settings.account.signOutBrowser")} onClick={()=>go("account","mausbot-account")}/>
      {profile?.email && <SettingRow title="StartupBot ID" subtitle={t("browserWorkspace.security")}>
        <a className="settings-quiet" href={accountURL} target="_blank" rel="noopener noreferrer">{t("settings.simple.ai.manage")} ↗</a>
      </SettingRow>}
    </SettingsRows>
  </SettingsGroup>;
}

export function WebBrowser(){
  const {go}=useSettingsShell();
  return <>
    <SettingsGroup label={t("settings.page.browser")} block="browser">
      <SettingsRows selectWidth={208}><LanguageRow simple/><SendKeyRow simple/>
        <SettingsLinkRow title={t("settings.page.devices")} onClick={()=>go("devices")}/>
        <SettingsLinkRow title={t("settings.page.account")} onClick={()=>go("account")}/>
      </SettingsRows>
    </SettingsGroup>
    <SettingsGroup label={t("notifications.title")} block="notifications"><SettingsRows><NotificationRows simple/></SettingsRows></SettingsGroup>
  </>;
}

export function WebColors(){
  const {save,busy,status,prefs,reset}=usePreferences();
  const [color,select]=useState(prefs.accent || "#405ae6");
  const [light,bright]=useState(prefs.day || "#ffffff");
  const [dark,shade]=useState(prefs.night || "#121212");
  const fields=[
    {label:t("settings.customThemes.accent"),value:color,change:select},
    {label:t("settings.customThemes.canvas")+" · "+t("settings.theme.light"),value:light,change:bright},
    {label:t("settings.customThemes.canvas")+" · "+t("settings.theme.dark"),value:dark,change:shade},
  ];
  const update=async(clear:boolean)=>{
    const next=clear?{accent:"",day:"",night:""}:{accent:color,day:light,night:dark};
    if (!await save(next)) return;
    if (clear) {select("#405ae6");bright("#ffffff");shade("#121212");}
    const {wearTheme}=await import("@/lib/theme/runtime");
    wearTheme(clear?null:{id:"web",theme:{name:"StartupBot",accent:color,light:{canvas:light},dark:{canvas:dark}}});
  };
  return <SettingsGroup label={t("settings.customThemes.title")} block="custom-themes">
    <SettingsRows>
      {fields.map(({label,value,change})=><SettingRow key={label} title={label}>
        <input type="color" value={value} className="size-11 rounded-lg p-1" disabled={busy} aria-label={label}
          onChange={e=>{change(e.target.value);reset();}}/>
      </SettingRow>)}
      <div className="flex flex-wrap items-center gap-2 p-3" data-save-look="">
        <button className="ui-button" disabled={busy} type="button" onClick={()=>void update(false)}>{t("common.save")}</button>
        <button className="ui-button" disabled={busy} type="button" onClick={()=>void update(true)}>{t("settings.customThemes.reset")}</button>
        {status}
      </div>
    </SettingsRows>
  </SettingsGroup>;
}

export function WebDiagnostics(){
  const {go}=useSettingsShell();
  const [results,setResults]=useState<Array<[string,boolean]>>([]);
  function check(){
    const {native,mime,call,tiny}=voiceOptions();
    setResults([
      [t("browserWorkspace.secure"),window.isSecureContext],
      [t("browserWorkspace.mic"),!!navigator.mediaDevices?.getUserMedia],
      ["TinyASR",tiny],
      [t("browserWorkspace.dictation"),!!native],
      [t("browserWorkspace.audio"),!!mime],
      ["WebRTC",call],
      [t("chat.speak.read"),typeof window.speechSynthesis?.speak==="function"],
      [t("notifications.title"),typeof window.Notification!=="undefined"],
      [t("browserWorkspace.image"),typeof window.createImageBitmap==="function"],
    ]);
  }
  return <SettingsGroup label={t("settings.app.diagnostics")} block="diagnostics">
    <SettingsRows>
      <SettingRow title={t("browserWorkspace.capabilities")} subtitle={t("browserWorkspace.checkHint")}>
        <button type="button" className="ui-button" data-web-check="" onClick={check}>{t("kenGoal.check")}</button>
      </SettingRow>
      {results.map(([label,available])=><SettingRow title={label} key={label}><span className="text-sm">{available?t("browserWorkspace.supported"):t("model.simple.unavailable")}</span></SettingRow>)}
      <SettingsLinkRow title={t("settings.data.storage")} onClick={()=>go("data")}/>
    </SettingsRows>
  </SettingsGroup>;
}
