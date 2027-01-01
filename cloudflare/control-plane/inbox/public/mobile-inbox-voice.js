export async function captionSamples(file) {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const audio = await decoder.decodeAudioData(await file.arrayBuffer());
  if (audio.sampleRate !== 16000 || !audio.length || audio.duration > 62) throw Error("dictation_failed");
  const samples = Int16Array.from(audio.getChannelData(0), x => Math.round(Math.max(-1, Math.min(1, x)) * 32767));
  const bytes = new Uint8Array(samples.buffer);
  let data = "";
  for (let i = 0; i < bytes.length; i += 16384) data += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(data);
}

let readyUser, mobilePort, pushEnabled;
const downloads=new Map();
export function saveOnAndroid(event,name,url) {
  if (!url.startsWith("blob:") || !mobilePort || !readyUser) return;
  event.preventDefault();
  const user=readyUser, id=crypto.randomUUID(), port=mobilePort;
  void fetch(url).then(res=>res.blob()).then(blob=>{
    if (user!==readyUser || mobilePort!==port || !blob.size || blob.size>1_000_000_000) return;
    downloads.set(id,blob);
    setTimeout(()=>downloads.delete(id),1800000);
    port.postMessage(JSON.stringify({action:"savePrivate",id,name,size:blob.size}));
  }).catch(()=>downloads.delete(id));
}
async function sendSlice(port,{id,offset}) {
  const blob=downloads.get(id);
  if (!blob || !Number.isInteger(offset) || offset<0 || offset>=blob.size) return;
  const bytes=new Uint8Array(await blob.slice(offset,offset+196608).arrayBuffer());
  if (downloads.get(id)!==blob || mobilePort!==port) return;
  let raw="";
  for (let i=0;i<bytes.length;i+=16384) raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
  port.postMessage(JSON.stringify({action:"slice",id,offset,data:btoa(raw)}));
  if (offset+bytes.length===blob.size) downloads.delete(id);
}
export function registerMobileInbox(user, push = false) {
  if (user!==readyUser) downloads.clear();
  readyUser = user;
  pushEnabled = push;
  if (user && pushEnabled) mobilePort?.postMessage(JSON.stringify({action:"inboxReady",user}));
}

export function connectMobileVoice(receive, available) {
  const platform = new URLSearchParams(location.search).get("mobile");
  function bind(send, sendCaption) {
    return {
      ...(sendCaption && { async caption(file, id, current) {
        const language = navigator.language || navigator.languages?.[0] || "";
        const pcm = await captionSamples(file);
        if (current()) sendCaption({ action: "caption", id, language, pcm });
      }}),
      requestMicrophone: () => navigator.userActivation?.isActive === true,
      requestHeldMicrophone: event => {
        // A touch can still be down before the WebView reports click activation.
        const mic = document.getElementById("dictate-voice");
        if (!(event instanceof PointerEvent) || !event.isTrusted || !event.isPrimary ||
          event.type !== "pointerdown" || event.button !== 0 || !mic?.contains(event.target) ||
          !mic.hasPointerCapture?.(event.pointerId) || mic.disabled || mic.hidden || document.hidden) return false;
        return event.pointerType === "touch" || navigator.userActivation?.isActive === true;
      },
      async dictate(action, id) {
        if (action === "start" && !navigator.userActivation.isActive) return false;
        send({ action, id });
        return true;
      },
    };
  }
  if (platform === "ios" && window.webkit?.messageHandlers?.startupbotVoice) {
    window.addEventListener("startupbot-mobile-dictation", event => receive(event.detail));
    const caption = window.webkit.messageHandlers.startupbotVoiceCaption;
    const send = message => window.webkit.messageHandlers.startupbotVoice.postMessage(message);
    return {
      ...bind(send, caption && (message => caption.postMessage(message))),
      recordingPrompt(id) {
        send({ action: "recordPrompt", id });
        return () => send({ action: "recordPromptEnded", id });
      },
    };
  }
  if (platform !== "android" || window.top !== window || window.opener || location.protocol !== "https:") return null;
  let proof;
  window.addEventListener("startupbot-android-voice", event => {
    if (event instanceof CustomEvent && typeof event.detail === "string" && event.detail.length === 36) proof = event.detail;
  }, { once: true });
  window.addEventListener("message", function connect(event) {
    if (event.source !== null || (event.origin !== "" && event.origin !== "null")) return;
    const port = event.ports[0];
    if (event.data !== "startupbot-mobile-voice" || !port) return;
    window.removeEventListener("message", connect);
    port.onmessage = response => {
      if (port !== mobilePort) return;
      try {
        const message=JSON.parse(response.data);
        if (message.action === "voiceCapabilities") {
          if (!proof || message.nonce !== proof || message.caption !== true) return;
          proof = undefined;
          available(bind(send, send));
        } else if (message.action==="readPrivate") void sendSlice(port,message).catch(()=>downloads.delete(message.id));
        else receive(message);
      } catch {}
    };
    mobilePort = port;
    registerMobileInbox(readyUser, pushEnabled);
    const send = message => {
      if (port !== mobilePort) throw Error("dictation_unavailable");
      port.postMessage(JSON.stringify(message));
    };
    available(bind(send));
  });
  return null;
}
