import { Select } from "./Select";
import { BrowserDictation, dictationService, useBrowserDictation } from "./BrowserDictation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Mic, Phone, Settings, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { browserVoiceRate, listLocalSystemVoices, localSystemVoicesAvailable, remoteSystemVoice, setRemoteSystemVoice } from "@/lib/local-voice";
import { speaker } from "@/lib/tts";
import { startVoice, voiceOptions, type VoiceMode, type VoiceStatus, type VoiceService, type VoiceIssue } from "@/lib/browser-voice";
import { useStoreSelector } from "@/state/store-select";
import { SettingsGroup } from "./SettingsPrimitives";

const button="ui-button min-h-11! max-w-full whitespace-normal break-words";
function notice(reason:VoiceIssue) {
  switch (reason) {
    case "permission":return t("browserVoice.permission");
    case "empty":return t("browserVoice.empty");
    case "device":return t("browserVoice.device");
    case "limit":return t("browserVoice.limit");
    case "billing":return t("browserVoice.billing");
    case "timeout":return t("browserVoice.timeout");
    default:return t("browserVoice.unavailable");
  }
}

export function BrowserVoiceSettings({botId}:{botId?:string}) {
  const id=botId||"*";
  const [voices,setVoices]=useState(listLocalSystemVoices);
  const [voice,setVoice]=useState(()=>remoteSystemVoice(id));
  const [rate,setRate]=useState(()=>browserVoiceRate(id));
  const [error,setError]=useState(false);
  useEffect(()=>{
    const update=()=>setVoices(listLocalSystemVoices());
    window.speechSynthesis?.addEventListener?.("voiceschanged",update);
    return ()=>window.speechSynthesis?.removeEventListener?.("voiceschanged",update);
  },[]);
  return <SettingsGroup block="voice" label={t("voice.title")}>
    <div data-web-voice-settings="" className="space-y-3 px-4 py-3 text-sm leading-5">
      <p className="text-ink-secondary">{t("browserVoice.settings")}</p>
      {localSystemVoicesAvailable() ? <>
        <label className="block">{t("voice.title")}
          <Select native size="lg" className="w-full max-w-full" value={voice} onChange={e=>{
            setRemoteSystemVoice(id,e.target.value);setVoice(remoteSystemVoice(id));setError(remoteSystemVoice(id)!==e.target.value);
          }}>
            <option value="">{t("call.live.defaultVoice")}</option>
            {voices.map((v,i)=><option key={v.id+i} value={v.id}>{v.label} · {v.description}</option>)}
          </Select>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <label>{t("voice.playbackRate")} <Select native size="lg" className="w-full max-w-full" value={rate} onChange={e=>{
            try { localStorage.setItem("startupbot.speak.rate."+id,e.target.value);setRate(Number(e.target.value));setError(false); }
            catch {setError(true);}
          }}>{[0.5,0.75,1,1.25,1.5,1.75,2].map(n=><option key={n} value={n}>{n}×</option>)}</Select></label>
          <button type="button" className={button} onClick={()=>void speaker.speak(t("brand.slogan"),{botId})}>{t("chat.speak.read")}</button>
          <button type="button" className={button} onClick={()=>speaker.stop()}>{t("chat.speak.stop")}</button>
        </div>
        {error&&<p role="alert">{t("settings.features.error")}</p>}
      </>:<p>{t("browserVoice.noPlayback")}</p>}
    </div>
  </SettingsGroup>;
}

export function BrowserVoiceDialog({mode,close,insert,startInline}:{mode:VoiceMode;close:()=>void;insert:(text:string,readReply:boolean)=>void;startInline?:()=>void}) {
  const instances=useStoreSelector(s=>s.instances);
  const access=instances.some(i=>i.instanceId==="openai");
  const loading=!instances.length;
  const ref=useRef<HTMLDialogElement>(null);
  const action=useRef<ReturnType<typeof startVoice>|null>(null);
  const [status,show]=useState<VoiceStatus>();
  const [issue,problem]=useState<VoiceIssue>();
  const [preview,display]=useState("");
  const [mute,setMute]=useState(false);
  const [kind,setKind]=useState(mode);
  const closeRef=useRef(close);
  closeRef.current=close;
  const live=kind==="live", turns=kind==="turns";
  const {native,mime,call,tiny}=voiceOptions();
  const settings=useBrowserDictation(tiny && !live);
  const choosing=tiny && !live && settings.catalog===undefined;
  const [service,setService]=useState<VoiceService>();
  const [automatic,setAutomatic]=useState(mode==="dictation" && tiny);
  const spoken=settings.choice || settings.appLanguage;
  const preferred=dictationService(settings.catalog,spoken,!!native);
  const pending=automatic && (choosing || !!preferred);
  const title=mode==="dictation"?t("composer.dictation.start"):t("call.mode.menu");
  function stop() {
    action.current?.cancel();
    action.current=null;
  }
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    const hide=()=>{stop();closeRef.current();};
    const visibility=()=>{if (document.hidden) hide();};
    const session=(e:StorageEvent)=>{if (!e.key||e.key==="startupbot.web.session") hide();};
    window.addEventListener("storage",session);
    window.addEventListener("pagehide",hide);
    document.addEventListener("visibilitychange",visibility);
    return ()=>{
      stop();
      dialog.close();
      window.removeEventListener("storage",session);
      window.removeEventListener("pagehide",hide);
      document.removeEventListener("visibilitychange",visibility);
    };
  },[]);
  const begin=(service:VoiceService)=>{
    if (action.current || choosing || document.hidden || !ref.current?.open) return;
    setAutomatic(false);
    problem(undefined);display("");setMute(false);
    speaker.stop();
    setService(service);
    if (!tiny && kind === "dictation" && service === "native" && startInline) {
      close();
      startInline();
      return;
    }
    show("connecting");
    action.current=startVoice(service,{
      status:show,preview:display,spoken:tiny && (settings.catalog || service==="native") ? spoken : undefined,
      continuous:kind==="dictation",
      transcript(text){insert(text,turns && localSystemVoicesAvailable());close();},
      error(e){action.current=null;show(undefined);display("");problem(e);},
    });
  };
  const startDefault=useEffectEvent(()=>{
    if (preferred) begin(preferred);
    else setAutomatic(false);
  });
  useEffect(()=>{
    if (automatic && !choosing) startDefault();
  },[automatic,choosing]);
  const dismiss=()=>{stop();close();};
  const options=()=>{
    stop();
    setAutomatic(false);
    show(undefined);
    setService(undefined);
    display("");
  };
  return createPortal(<dialog ref={ref} data-web-voice={kind} aria-label={title}
    onCancel={e=>{e.preventDefault();dismiss();}} onKeyDown={e=>e.stopPropagation()}
    className="fixed inset-0 m-auto max-h-[88dvh] w-[min(420px,94vw)] space-y-3 overflow-y-auto rounded-2xl bg-menu p-4 text-sm leading-5 text-ink shadow-2xl backdrop:bg-black/40">
    <div className="flex items-center gap-2">{live?<Phone size={19}/>:<Mic size={19}/>}
      <h2 className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
      {mode==="dictation" && tiny && !preview && (status==="connecting" || status==="listening") &&
        <button type="button" data-voice-options="" aria-label={t("voice.hearLanguage")} title={t("voice.hearLanguage")}
          className="grid size-11 place-items-center rounded-full hover:bg-menu-hover" onClick={options}><Settings size={17}/></button>}
      <button type="button" aria-label={t("common.close")} className="grid size-11 place-items-center rounded-full hover:bg-menu-hover" onClick={dismiss}><X size={17}/></button>
    </div>
    {pending ? <p role="status">{t("settings.customThemes.loading")}</p> : !status ? <>
      {mode!=="dictation" && <div className="flex gap-2">{(["turns","live"] as const).map(option=>
        <button key={option} type="button" className={button+" flex-1 aria-pressed:bg-ink aria-pressed:text-app"}
          aria-pressed={kind===option} onClick={()=>{setKind(option);problem(undefined);}}>{t(option==="live"?"call.mode.live":"call.mode.turns")}</button>)}</div>}
      {live ? <>
        <p>{t("browserVoice.live")}</p>
        {!call?<p>{notice("device")}</p>:access && <button type="button" className={button} onClick={()=>begin("live")}>{t("call.voiceSetup.startCall")}</button>}
      </>:<>
        <p>{turns && !localSystemVoicesAvailable()
          ? t("browserVoice.dictateOnly")
          :turns?t("browserVoice.turns"):
          t("browserVoice.edit")}</p>
        {tiny && <BrowserDictation native={!!native} settings={settings} start={()=>begin("tiny")}/>}
        {native && <div className="space-y-2">
          <button className={button} type="button" data-voice-device="" disabled={choosing} onClick={()=>begin("native")}>{t("browserVoice.browser")}</button>
          <p className="text-ink-secondary">{t("browserVoice.online")}</p>
        </div>}
        {mime && access && <div className="space-y-2 border-t border-hairline pt-3">
          <p className="text-ink-secondary">{t("browserVoice.clip")}</p>
          <button className={button} type="button" data-voice-openai="" disabled={choosing} onClick={()=>begin("clip")}>{t("browserVoice.record")}</button>
        </div>}
        {!tiny&&!native&&!mime && <p>{t("browserVoice.keyboard")}</p>}
      </>}
      {loading && (live?call:mime) && <p role="status">{t("browserVoice.checking")}</p>}
      {!loading && !access && (live?call:mime) && <p className="text-ink-secondary">{t("browserVoice.connect")}</p>}
      {issue && <p role="alert" className="text-danger">{notice(issue)}</p>}
    </>:<>
      <p role="status" className="font-medium">{status==="connecting" && service==="tiny" ? "TinyASR · " + t("settings.customThemes.loading") : status==="connecting"?t("call.live.connecting"):status==="listening"?(service==="tiny"?"TinyASR · ":"")+t("call.turns.listening"):status==="live"?t("call.mode.live"):t("browserVoice.transcribing")}</p>
      {service==="native" && <p className="text-ink-secondary">{t("browserVoice.online")}</p>}
      {preview && <p className="max-h-40 overflow-y-auto break-words">{preview}</p>}
      <div className="flex flex-wrap gap-2">
        {status==="listening"&&<button type="button" className={button} onClick={()=>action.current?.finish()}>{t("composer.dictation.stop")}</button>}
        {status==="live"&&<button type="button" className={button} onClick={()=>{action.current?.mute(!mute);setMute(!mute);}}>{t(mute?"call.live.unmute":"call.live.mute")}</button>}
        <button type="button" className={button+" text-danger"} onClick={dismiss}>{t(live?"call.live.hangUp":status==="sending"?"common.close":"common.cancel")}</button>
      </div>
    </>}
  </dialog>,document.body);
}
