import { serverFetch } from "./relay-server";
import { activeLocale } from "./i18n";
import { startTinyDictation, tinySystemTag } from "./tiny-dictation";

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: {results: ArrayLike<{0:{transcript:string};isFinal?:boolean}>}) => void;
  onerror: (event: {error:string}) => void;
  onend: () => void;
  start():void;
  stop():void;
  abort():void;
}
type Recognizer = new () => Recognition;
export function speechLanguage(...preferences: (string | undefined)[]) {
  for (const tag of preferences) {
    if (!tag) continue;
    try {
      const locale = new Intl.Locale(tag.replaceAll("_", "-"));
      const {language, region} = locale.maximize();
      if (!language || locale.language === "und") continue;
      const regional = region ? language + "-" + region : locale.baseName;
      return locale.script && new Intl.Locale(regional).maximize().script !== locale.script
        ? locale.maximize().baseName : regional;
    } catch { /* skip malformed device preferences */ }
  }
  return "en-US";
}
export function voiceOptions() {
  const w = window as Window & { SpeechRecognition?: Recognizer; webkitSpeechRecognition?: Recognizer };
  const capture = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  return {
    tiny: import.meta.env?.VITE_STARTUPBOT_BROWSER_APP === "1" && capture &&
      typeof Worker === "function" && typeof WebAssembly !== "undefined" &&
      typeof AudioContext === "function" && typeof DecompressionStream === "function" && !!globalThis.crypto?.subtle,
    native: window.isSecureContext ? w.SpeechRecognition || w.webkitSpeechRecognition : undefined,
    mime: capture && typeof MediaRecorder !== "undefined" ?
      ["audio/webm","audio/mp4"].find(type => MediaRecorder.isTypeSupported?.(type)) : undefined,
    call: capture && typeof RTCPeerConnection !== "undefined",
  };
}

export type VoiceMode = "dictation" | "turns" | "live";
export type VoiceStatus = "connecting" | "listening" | "sending" | "live";
export type VoiceIssue = "permission" | "empty" | "failed" | "timeout" | "limit" | "billing" | "device";
export type VoiceService = "tiny" | "native" | "clip" | "live";

// A single foreground action owns its resources. Teardown invalidates all
// outstanding callbacks, including prompts that resolve after leaving a chat.
export function startVoice(service:VoiceService, events:{
  status:(state:VoiceStatus)=>void;
  preview:(text:string)=>void;
  confirmedSpeech?:(text:string)=>void;
  transcript:(text:string)=>void;
  error:(reason:VoiceIssue)=>void;
  continuous?:boolean;
  spoken?:string;
}) {
  const controller = new AbortController();
  const {signal} = controller;
  const options = voiceOptions();
  const fallbackLanguage = speechLanguage(activeLocale(), document.documentElement.lang);
  const selected = service !== "live" && events.spoken !== undefined
    ? tinySystemTag(events.spoken || activeLocale()) : undefined;
  const language = speechLanguage(selected, navigator.language, ...navigator.languages || [], fallbackLanguage);
  let tiny: ReturnType<typeof startTinyDictation> | undefined;
  let audio:HTMLAudioElement|undefined;
  let stream:MediaStream|undefined;
  let peer:RTCPeerConnection|undefined;
  let recorder:MediaRecorder|undefined;
  let recognition:Recognition|undefined;
  let timer:number|undefined;
  let finished=false;
  const stopTracks=()=>stream?.getTracks().forEach(track=>track.stop());
  function cancel() {
    if (signal.aborted) return;
    controller.abort();
    tiny?.cancel();
    clearTimeout(timer);
    try { recognition?.abort(); } catch { /* already closed */ }
    try { if (recorder?.state==="recording") recorder.stop(); } catch { /* release tracks even if already stopped */ }
    stopTracks();
    peer?.close();
    if (audio) { audio.pause(); audio.srcObject=null; }
  }
  function fail(reason:VoiceIssue) {
    if (signal.aborted) return;
    cancel();
    events.error(reason);
  }
  function timeout(ms:number, reason:VoiceIssue="timeout") {
    clearTimeout(timer);
    timer=window.setTimeout(()=>fail(reason),ms);
  }
  const done=(text:string)=>{
    if (signal.aborted) return;
    if (!text.trim()) return fail("empty");
    cancel();
    events.transcript(text.trim());
  };
  async function submit(live:boolean,body:BodyInit) {
    timeout(35000);
    const res=await serverFetch(live?"/api/web/live":"/api/web/transcribe",{
      method:"POST",body,signal,headers:{"x-voice-confirm":"openai",
        "x-voice-language":language.split("-")[0],...(live?{"content-type":"application/json"}:{})},
    });
    if (!res.ok) {
      fail([403,428,429].includes(res.status)?"billing":"failed");
      return;
    }
    return res.json();
  }
  function listen(locale = language) {
    if (!options.native) return fail("device");
    const engine=recognition=new options.native();
    engine.lang=locale;
    engine.continuous=!!events.continuous;
    engine.interimResults=true;
    let text="", confirmed="";
    engine.onresult=event=>{
      if (signal.aborted || recognition !== engine) return;
      const hadInterim=text!==confirmed;
      const results=Array.from(event.results);
      const words=results.map(r=>r[0].transcript.trim());
      confirmed=words.filter((_,i)=>results[i].isFinal!==false).join(" ").trim();
      events.confirmedSpeech?.(confirmed);
      const next=words.join(" ").trim();
      if (next===text || (!next && !hadInterim)) return;
      text=next;
      events.preview(text);
    };
    engine.onerror=e=>{
      if (signal.aborted || recognition !== engine) return;
      if (e.error==="language-not-supported" && !selected && !finished && !text && locale!==fallbackLanguage) {
        recognition=undefined;
        try { listen(fallbackLanguage); } catch { fail("device"); }
        return;
      }
      fail(["not-allowed","service-not-allowed","audio-capture"].includes(e.error)?"permission":e.error==="no-speech"?"empty":"failed");
    };
    engine.onend=()=>{ if (recognition === engine) done(confirmed); };
    engine.start();
    if (signal.aborted || recognition !== engine) return;
    events.status("listening");
    timeout(90000,"limit");
  }
  function record(media:MediaStream) {
    if (!options.mime) return fail("device");
    const mic=recorder=new MediaRecorder(media,{mimeType:options.mime,audioBitsPerSecond:64000});
    let bytes=0;
    const chunks:Blob[]=[];
    mic.ondataavailable=e=>{
      if (signal.aborted) return;
      if ((bytes+=e.data.size)>4*1024*1024) return fail("limit");
      chunks.push(e.data);
    };
    mic.onerror=()=>fail("failed");
    mic.onstop=()=>{
      stopTracks();
      if (signal.aborted) return;
      if (!finished || !bytes) return fail("empty");
      const audio=new Blob(chunks,{type:options.mime});
      void submit(false,audio).then(result=>done(result?.text||"")).catch(()=>fail("failed"));
    };
    mic.start(1000);
    events.status("listening");
    timeout(90000,"limit");
  }
  async function connect(media:MediaStream) {
    const pc=peer=new RTCPeerConnection();
    const output=audio=new Audio();
    output.autoplay=true;
    pc.ontrack=({track})=>{
      if (signal.aborted) return;
      output.srcObject=new MediaStream([track]);
      void output.play().catch(()=>fail("device"));
    };
    pc.onconnectionstatechange=()=>{
      if (signal.aborted) return;
      if (pc.connectionState==="connected") {
        clearTimeout(timer);
        events.status("live");
      }
      if (["failed","closed","disconnected"].includes(pc.connectionState)) fail("failed");
    };
    pc.addTrack(media.getAudioTracks()[0],media);
    const channel=pc.createDataChannel("oai-events");
    channel.onclose=()=>fail("failed");
    channel.onmessage=e=>{
      try { if (JSON.parse(e.data).type==="error") fail("failed"); } catch { /* other events */ }
    };
    await pc.setLocalDescription(await pc.createOffer());
    if (signal.aborted) return;
    if (pc.iceGatheringState!=="complete") await new Promise<void>(resolve=>{
      const id=setTimeout(resolve,2000);
      pc.onicegatheringstatechange=()=>{
        if (pc.iceGatheringState==="complete") {clearTimeout(id);resolve();}
      };
    });
    if (signal.aborted) return;
    const result=await submit(true,JSON.stringify({sdp:pc.localDescription?.sdp}));
    if (!signal.aborted) await pc.setRemoteDescription({type:"answer",sdp:result.sdp});
  }
  function localDictation() {
    if (!options.tiny || document.hidden) return fail("device");
    tiny = startTinyDictation(activeLocale(), {
      ready() { if (!signal.aborted && !finished) events.status("listening"); },
      update(text) {
        if (signal.aborted || !text.trim()) return;
        events.preview(text);
      },
      complete: done,
      end(failed) { fail(failed ? "failed" : "empty"); },
      permissionDenied() { fail("permission"); },
      fallback() { fail("failed"); },
    }, events.spoken || "");
  }
  async function start() {
    events.status("connecting");
    if (service==="tiny") return localDictation();
    timeout(35000);
    if (service==="native") return listen();
    const media=stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true},video:false});
    if (signal.aborted) return stopTracks();
    media.getAudioTracks()[0].onended=()=>fail("device");
    if (service==="live") await connect(media); else record(media);
  }
  void Promise.resolve().then(()=>signal.aborted ? undefined : start()).catch(error=>fail(error?.name==="NotAllowedError"?"permission":error?.name==="NotFoundError"?"device":"failed"));
  return {
    cancel,
    mute:(value:boolean)=>stream?.getAudioTracks().forEach(track=>{track.enabled=!value;}),
    finish(){
      if (signal.aborted||finished) return;
      finished=true;
      events.status("sending");
      timeout(10000);
      try {
        if (tiny) tiny.finish();
        else if (recognition) recognition.stop();
        else if (recorder?.state==="recording") {recorder.stop();stopTracks();}
        else fail("failed");
      } catch {fail("failed");}
    },
  };
}
