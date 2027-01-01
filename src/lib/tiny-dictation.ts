export const tinyPreference = "startupbot.dictation.tiny";
export const tinyLanguageKey = tinyPreference + ".language";

export function tinyLanguage() {
  try { return localStorage.getItem(tinyLanguageKey) ?? ""; }
  catch { return ""; }
}

export function tinySystemTag(tag: string) {
  if (tag === "ar-x-gulf") return "ar-AE";
  if (tag === "ar-x-levant") return "ar-LB";
  if (tag === "uz-x-ru") return "uz-UZ";
  if (tag === "ja-hira" || tag === "ja-kana") return "ja-JP";
  return tag;
}

export function tinyPlatform() {
  const desktop = globalThis.window?.ogb;
  return desktop?.app?.ownPage !== false && ["darwin", "win32"].includes(desktop?.platform ?? "");
}

export function tinyEnabled() {
  try { return tinyPlatform() && localStorage.getItem(tinyPreference) !== "off"; }
  catch { return false; }
}

type Callbacks = {
  update(text: string): void;
  end(failed: boolean): void;
  fallback(): void;
  ready(): void;
  permissionDenied?(): void;
  complete?(text: string): void;
};

let owner: (() => void) | null = null;

export function stopTinyDictation() { owner?.(); }

export function startTinyDictation(tag: string, callbacks: Callbacks, choice = tinyLanguage()) {
  owner?.();
  const worker = new Worker("/tinyasr/worker.js");
  let active = true, ready = false, finishing = false, queued = 0;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let processor: ScriptProcessorNode | undefined;
  let timeout = setTimeout(fail, 100_000);

  function release() {
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
      processor = undefined;
    }
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    void context?.close().catch(() => {});
    context = undefined;
  }
  function cancel() {
    if (!active) return;
    active = false;
    owner = null;
    clearTimeout(timeout);
    worker.terminate();
    release();
  }
  function end(failed: boolean) {
    if (!active) return;
    cancel();
    callbacks.end(failed);
  }
  function fail() {
    if (!active) return;
    if (ready) return end(true);
    cancel();
    callbacks.fallback();
  }
  function finish() {
    if (!active || finishing) return;
    if (!processor) return end(false);
    finishing = true;
    release();
    clearTimeout(timeout);
    timeout = setTimeout(fail, 10000);
    worker.postMessage({ finish: true });
  }
  owner = () => end(false);
  worker.onerror = worker.onmessageerror = fail;
  worker.onmessage = async ({ data }) => {
    if (!active) return;
    if (data.failed) return fail();
    if (!data.ready) {
      queued--;
      if (data.final && callbacks.complete) {
        cancel();
        callbacks.complete(typeof data.text === "string" ? data.text : "");
        return;
      }
      if (data.text) callbacks.update(data.text);
      if (data.final) end(false);
      return;
    }
    ready = true;
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!active) return media.getTracks().forEach(track => track.stop());
      stream = media;
      for (const track of media.getTracks()) track.onended = finish;
      context = new AudioContext({ sampleRate: 16000 });
      processor = context.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = event => {
        if (!active || finishing) return;
        if (++queued > 128) return fail();
        const pcm = event.inputBuffer.getChannelData(0).slice();
        worker.postMessage(pcm, [pcm.buffer]);
      };
      context.createMediaStreamSource(media).connect(processor);
      processor.connect(context.destination);
      await context.resume();
      if (!active || finishing) return;
      clearTimeout(timeout);
      timeout = setTimeout(finish, 300_000);
      callbacks.ready();
    } catch (error) {
      if (!active) return;
      if (!stream && error instanceof DOMException && error.name === "NotAllowedError" && callbacks.permissionDenied) {
        cancel();
        callbacks.permissionDenied();
      } else end(true);
    }
  };
  try { worker.postMessage({ tag: choice || tag }); }
  catch (error) { cancel(); throw error; }
  return { cancel, finish };
}
