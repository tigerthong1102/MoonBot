import { activeLocale } from "./i18n";
import { tinyEnabled, tinyLanguage } from "./tiny-dictation";

const MAX_SAMPLES = 62 * 16_000;

export async function captionVoiceFile(file: File, signal: AbortSignal): Promise<string> {
  if (!file.size || file.size > 4 * 1024 * 1024 || !tinyEnabled()) throw Error("Audio unavailable");
  const decoder = new OfflineAudioContext(1, 1, 16_000);
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const audio = await decoder.decodeAudioData(bytes);
  if (audio.sampleRate !== 16_000 || !audio.length || audio.length > MAX_SAMPLES) throw Error("Invalid recording");
  return transcribe(audio.getChannelData(0), signal);
}

export function captionInboxSamples(pcm: string, signal: AbortSignal): Promise<string> {
  if (!pcm || pcm.length > Math.ceil(MAX_SAMPLES * 2 / 3) * 4) throw Error("Invalid recording");
  const raw = atob(pcm);
  if (!raw.length || raw.length % 2 || raw.length > MAX_SAMPLES * 2) throw Error("Invalid samples");
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  return transcribe(Float32Array.from(new Int16Array(bytes.buffer), x => x / 32768), signal);
}

function transcribe(samples: Float32Array, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!tinyEnabled()) throw Error("TinyASR unavailable");
  return new Promise((resolve, reject) => {
    const worker = new Worker("/tinyasr/worker.js");
    let offset = 0, done = false, partial = "";
    const timer = window.setTimeout(fail, 115_000);
    function finish(words?: string) {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", fail);
      clearTimeout(timer);
      worker.terminate();
      if (words) resolve(words);
      else reject(Error("Transcription unavailable"));
    }
    function fail() { finish(); }
    signal.addEventListener("abort", fail, { once: true });
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (done) return;
      if (data.failed) return fail();
      if (typeof data.text === "string" && data.text.trim()) partial = data.text.trim();
      if (data.final) return finish(partial);
      try {
        if (offset === samples.length) worker.postMessage({ finish: true });
        else {
          const frame = samples.slice(offset, offset + 16_384);
          offset += frame.length;
          worker.postMessage(frame, [frame.buffer]);
        }
      } catch { fail(); }
    };
    try { worker.postMessage({ tag: tinyLanguage() || activeLocale() }); }
    catch { fail(); }
  });
}
