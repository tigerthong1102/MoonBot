import { captionSamples, connectMobileVoice } from "./mobile-inbox-voice.js";

const formats = [
  ["audio/mp4;codecs=mp4a.40.2", "m4a"],
  ["audio/webm;codecs=opus", "webm"],
  ["audio/mp4", "m4a"],
];
const recordingFormats = () => typeof MediaRecorder === "function"
  ? formats.filter(([type]) => MediaRecorder.isTypeSupported(type))
  : [];

export function browserSpeechLanguage(...preferences) {
  for (const tag of preferences) {
    if (!tag) continue;
    try {
      const locale = new Intl.Locale(tag.replaceAll("_", "-"));
      const {language, region} = locale.maximize();
      if (!language || locale.language === "und") continue;
      const regional = region ? language + "-" + region : locale.baseName;
      return locale.script && new Intl.Locale(regional).maximize().script !== locale.script
        ? locale.maximize().baseName : regional;
    } catch {}
  }
  return "en-US";
}

function browserDictation(receive, t) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!window.isSecureContext || !Recognition || !t("browserVoice.online") || new URLSearchParams(location.search).has("mobile")) return null;
  let session, accepted = false;
  return {
    resetAccount() { accepted = false; },
    requestMicrophone: () => true,
    async dictate(action, id) {
      if (action !== "start") {
        if (session?.id !== id) return false;
        if (action === "finish") { session.finishing = true; session.engine.stop(); }
        else {
          const old = session;
          session = null;
          old.engine.abort();
        }
        return true;
      }
      if (!accepted && !window.confirm(t("browserVoice.online"))) {
        receive({id, status: "done"});
        return true;
      }
      accepted = true;
      const fallback = browserSpeechLanguage(document.documentElement.lang);
      function listen(language) {
        const engine = new Recognition();
        engine.lang = language;
        engine.interimResults = true;
        engine.continuous = true;
        session = {id, engine};
        const end = status => {
          if (session?.engine !== engine) return;
          session = null;
          receive({id, status});
        };
        engine.onresult = event => {
          if (session?.engine !== engine) return;
          const text = Array.from(event.results, result => result[0].transcript.trim()).join(" ").trim();
          if (!text || text === session.text) return;
          session.text = text;
          receive({id, text});
        };
        engine.onerror = event => {
          if (session?.engine !== engine) return;
          if (event.error === "language-not-supported" && !session.text && !session.finishing && language !== fallback) {
            try { listen(fallback); } catch { end("unavailable"); }
            return;
          }
          end(event.error === "not-allowed" ? "unavailable" : "failed");
        };
        engine.onend = () => end("done");
        try { engine.start(); } catch { end("unavailable"); }
      }
      listen(browserSpeechLanguage(navigator.language, ...(navigator.languages || []), fallback));
      return true;
    },
  };
}

export function voiceComposer({ recordButton, dictateButton, cancelButton, status, draft, desktop, eligible, maxBytes, stage, captionTarget, changed, error, t }) {
  let bridge = window.startupbotInboxVoice;
  const recordings = new WeakSet();
  let active = null;
  let press = null;
  let held = false;
  const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
  const supportsRecording = Boolean((!desktop || bridge) && navigator.mediaDevices?.getUserMedia && recordingFormats().length);
  const update = () => {
    recordButton.hidden = !supportsRecording || !maxBytes();
    dictateButton.hidden = !bridge;
    recordButton.disabled = !eligible() || (active !== null && active.type !== "record");
    dictateButton.disabled = !eligible() || (active !== null && active.type !== "dictate" && !active.held);
    const label = (button, key, pressed) => {
      const text = t(key);
      button.title = text;
      button.setAttribute("aria-label", text);
      button.setAttribute("aria-pressed", String(pressed));
    };
    label(recordButton, active?.type === "record" ? "personalInbox.stopRecording" : "personalInbox.recordVoice", active?.type === "record");
    label(dictateButton, active?.held ? "personalInbox.stopRecording" : active?.type === "dictate" ? "composer.dictation.stop" : "composer.dictation.start", Boolean(active?.held || active?.type === "dictate"));
    cancelButton.hidden = !active;
    cancelButton.title = t(active?.type === "record" ? "personalInbox.discardVoice" : "common.cancel");
    cancelButton.setAttribute("aria-label", cancelButton.title);
    status.hidden = !active;
    status.textContent = active?.type === "record" ?
      (active.recorder ? t("personalInbox.recordingVoice") : t("personalInbox.startingVoice")) :
      active?.phase === "preparing" ? t("personalInbox.startingVoice") :
      active ? t("personalInbox.dictatingVoice") : "";
  };
  function endRecordingPrompt(entry) {
    const finish = entry.endPrompt;
    entry.endPrompt = null;
    try { finish?.(); return true; }
    catch { return false; }
  }
  function release(entry) {
    if (active !== entry) return false;
    active = null;
    clearTimeout(entry.timeout);
    entry.resume?.();
    endRecordingPrompt(entry);
    stopTracks(entry.stream);
    changed();
    return true;
  }
  function discard() {
    if (press) {
      clearTimeout(press.timer);
      press = null;
      held = true;
    }
    const entry = active;
    if (!entry) return;
    if (entry.type === "dictate" && draft.value === entry.last) draft.value = entry.base;
    release(entry);
    if (entry.recorder?.state === "recording") entry.recorder.stop();
    if (entry.type !== "record") void bridge.dictate("cancel", entry.id).catch(() => {});
  }
  function canCaption(file) {
    return recordings.has(file) && Boolean(bridge?.caption || bridge?.captionPCM) && typeof OfflineAudioContext === "function";
  }
  async function caption(file) {
    if (!canCaption(file) || active || draft.value || !eligible() || !captionTarget?.(file)) return;
    const entry = { id: crypto.randomUUID(), type: "caption", file };
    active = entry;
    changed();
    const fail = () => {
      if (active !== entry) return;
      discard();
      error("dictation_failed");
    };
    entry.timeout = setTimeout(fail, 120000);
    const current = () => active === entry && eligible() && !draft.value && captionTarget(file);
    try {
      if (bridge.captionPCM) {
        const pcm = await captionSamples(file);
        if (current() && !await bridge.captionPCM(entry.id, pcm)) fail();
      } else await bridge.caption(file, entry.id, current);
      if (active === entry && !current()) discard();
    } catch { fail(); }
  }
  function stopRecording(entry) {
    if (!entry.recorder) { discard(); return; }
    if (entry.recorder.state === "recording") {
      entry.stopping = true;
      const stream = entry.stream;
      entry.stream = null;
      try { entry.recorder.stop(); }
      catch { if (release(entry)) error("voice_failed"); }
      finally { stopTracks(stream); }
    }
  }
  function startRecorder(entry, candidates) {
    entry.recorder = null;
    for (const [index, [mimeType, extension]] of candidates.entries()) {
      try {
        const recorder = new MediaRecorder(entry.stream, { mimeType, audioBitsPerSecond: 32000 });
        const chunks = [];
        const startedAt = performance.now();
        entry.recorder = recorder;
        let bytes = 0;
        recorder.ondataavailable = event => {
          if (active !== entry || entry.recorder !== recorder || !event.data.size) return;
          if ((bytes += event.data.size) > maxBytes()) { discard(); error("voice_failed"); return; }
          chunks.push(event.data);
        };
        recorder.onerror = event => {
          if (active !== entry || entry.recorder !== recorder) return;
          if (!entry.stopping && !chunks.length && performance.now() - startedAt < 1000
            && ["EncodingError", "UnknownError", "NotSupportedError"].includes(event.error?.name)
            && entry.stream.getAudioTracks().some(track => track.readyState === "live")) {
            startRecorder(entry, candidates.slice(index + 1));
          } else if (release(entry)) error("voice_failed");
        };
        recorder.onstop = () => {
          if (entry.recorder !== recorder || !release(entry) || !eligible()) return;
          const file = new File(chunks, "startupbot-voice." + extension, { type: recorder.mimeType || mimeType });
          if (!file.size || file.size > maxBytes()) error("voice_failed");
          else { recordings.add(file); stage(file); }
        };
        recorder.start(1000);
        changed();
        return;
      } catch {
        entry.recorder = null;
      }
    }
    if (release(entry)) error("voice_failed");
  }
  async function record(held = false) {
    if (active?.type === "record") { stopRecording(active); return; }
    if (active || !eligible() || !maxBytes()) return;
    const candidates = recordingFormats();
    if (!candidates.length) return;
    const entry = {type: "record", held};
    active = entry;
    changed();
    try {
      if (bridge) {
        const allowed = held && bridge.requestHeldMicrophone ?
          bridge.requestHeldMicrophone(press?.event) : bridge.requestMicrophone();
        if (!(await allowed)) throw Error("voice_unavailable");
      }
      if (active !== entry) return;
      entry.endPrompt = bridge?.recordingPrompt?.(crypto.randomUUID());
      const stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation:true, noiseSuppression:true, autoGainControl:true}});
      if (active !== entry) { stopTracks(stream); return; }
      entry.stream = stream;
      const waitForPage = entry.endPrompt && window.startupbotInboxCovered;
      if (waitForPage) {
        for (const track of stream.getTracks()) track.enabled = false;
        await new Promise(resolve => {
          entry.resume = () => {
            clearTimeout(entry.timeout);
            window.removeEventListener("startupbot-inbox-visibility", entry.resume);
            entry.resume = null;
            resolve();
          };
          window.addEventListener("startupbot-inbox-visibility", entry.resume);
          entry.timeout = setTimeout(entry.resume, 4000);
        });
      }
      if (active !== entry) return;
      if (!endRecordingPrompt(entry)) throw Error("voice_unavailable");
      if (!eligible() || document.hidden || window.startupbotInboxCovered) { release(entry); return; }
      if (waitForPage) for (const track of stream.getTracks()) track.enabled = true;
      entry.timeout = setTimeout(() => stopRecording(entry), 60000);
      startRecorder(entry, candidates);
    } catch (cause) {
      if (release(entry)) error(cause?.name === "NotAllowedError" || cause?.name === "NotFoundError" || cause?.message === "voice_unavailable" ?
        "voice_unavailable" : "voice_failed");
    }
  }
  function timeCapture(entry) {
    entry.timeout = setTimeout(() => { if (active === entry) dictateButton.click(); }, 60000);
  }
  async function dictate() {
    if (!bridge) return;
    if (active?.type === "dictate") {
      const entry = active;
      if (entry.finishing) return;
      entry.finishing = true;
      clearTimeout(entry.timeout);
      entry.timeout = setTimeout(() => { if (active === entry) { discard(); error("dictation_failed"); } }, 10000);
      if (!(await bridge.dictate("finish", entry.id)) && release(entry)) error("dictation_failed");
      return;
    }
    if (active || !eligible()) return;
    const entry = { id: crypto.randomUUID(), type: "dictate", base: draft.value, last: draft.value };
    active = entry;
    changed();
    timeCapture(entry);
    try {
      if (!(await bridge.dictate("start", entry.id)) && release(entry)) error("dictation_unavailable");
    } catch {
      if (release(entry)) error("dictation_failed");
    }
  }
  function onDictation(message) {
    const entry = active;
    if (entry?.type === "caption" && message.id === entry.id) {
      release(entry);
      if (!eligible() || draft.value || !captionTarget(entry.file)) return;
      const text = typeof message.text === "string" && message.text.trim();
      if (!text || text.length > Math.min(1000, draft.maxLength < 0 ? 1000 : draft.maxLength)) {
        error(message.status === "unavailable" ? "dictation_unavailable" : "dictation_failed");
        return;
      }
      draft.value = text;
      draft.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    if (entry?.type !== "dictate") return;
    if (message.phase === "preparing" || message.phase === "listening") {
      if (entry.id !== message.phaseFor) return;
      if (entry.finishing || entry.phase === "listening" || entry.phase === message.phase) return;
      if (draft.value !== entry.last || !eligible()) { discard(); return; }
      clearTimeout(entry.timeout);
      entry.phase = message.phase;
      if (entry.phase === "preparing") {
        entry.timeout = setTimeout(() => {
          if (active === entry) { discard(); error("dictation_failed"); }
        }, 120000);
      } else timeCapture(entry);
      changed();
      return;
    }
    if (entry.id !== message.id) return;
    if (typeof message.text === "string") {
      if (draft.value !== entry.last || !eligible()) { discard(); return; }
      if (!message.text.trim()) return;
      const separator = entry.base && !/\s$/.test(entry.base) ? " " : "";
      const text = entry.base + (message.text ? separator + message.text : "");
      entry.last = draft.maxLength < 0 ? text : text.slice(0, draft.maxLength);
      draft.value = entry.last;
      changed();
    } else if (release(entry) && message.status !== "done") {
      error(message.status === "unavailable" ? "dictation_unavailable" : "dictation_failed");
    }
  }
  if (bridge) bridge.onDictation(onDictation);
  else bridge = connectMobileVoice(onDictation, connected => { bridge = connected; changed(); });
  const browser = !bridge && !desktop ? browserDictation(onDictation, t) : null;
  if (browser) bridge = browser;
  recordButton.onclick = () => void record();
  dictateButton.onpointerdown = event => {
    if (press || event.button !== 0 || event.isPrimary === false) return;
    held = false;
    if (active || !eligible() || !supportsRecording || !maxBytes()) return;
    dictateButton.setPointerCapture?.(event.pointerId);
    press = { event, id: event.pointerId, timer: setTimeout(() => {
      if (active || !eligible()) return;
      held = true;
      void record(true);
    }, 400) };
  };
  dictateButton.onpointerup = event => {
    if (event.pointerId !== press?.id) return;
    clearTimeout(press.timer);
    press = null;
    if (active?.held) stopRecording(active);
  };
  dictateButton.onpointercancel = dictateButton.onlostpointercapture = event => {
    if (event.pointerId === press?.id) discard();
  };
  dictateButton.oncontextmenu = event => { if (press) event.preventDefault(); };
  dictateButton.onclick = event => {
    if (held && event.detail !== 0) { held = false; return; }
    void dictate().catch(() => { discard(); error("dictation_failed"); });
  };
  cancelButton.onclick = discard;
  draft.addEventListener("input", () => { if (active && active.type !== "record") discard(); });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && active) { event.preventDefault(); discard(); }
  });
  window.addEventListener("pagehide", discard);
  document.addEventListener("visibilitychange", () => { if (document.hidden) discard(); });
  return {
    update, discard, caption, canCaption,
    changingSender(previous, next) {
      if (previous?.id !== next?.id) discard();
    },
    resetAccount() { discard(); browser?.resetAccount(); },
    removed(file) {
      if (active?.file === file && file) discard();
      recordings.delete(file);
    },
    get active() { return Boolean(active); },
  };
}
export function isVoiceMessage(name) {
  return name === "startupbot-voice.webm" || name === "startupbot-voice.m4a";
}
