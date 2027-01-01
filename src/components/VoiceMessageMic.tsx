import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Mic, Square } from "lucide-react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { tinyEnabled } from "@/lib/tiny-dictation";
import { captionVoiceFile } from "@/lib/voice-caption";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";

const LIMIT = 4 * 1024 * 1024;
export function voiceMessageFormat() {
  if (!window.ogb || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return;
  return ["audio/webm;codecs=opus", "audio/mp4"].find(type => MediaRecorder.isTypeSupported?.(type));
}

type Capture = {
  stream?: MediaStream;
  recorder?: MediaRecorder;
  timeout?: number;
  stopping?: boolean;
};
function release(capture: Capture) {
  clearTimeout(capture.timeout);
  try { if (capture.recorder?.state === "recording") capture.recorder.stop(); }
  finally { capture.stream?.getTracks().forEach(track => track.stop()); }
}

type Attach = (file: File, caption: string, signal: AbortSignal) => Promise<boolean>;

function Preview({ file, attach, close }: { file: File; attach: Attach; close(): void }) {
  const [caption, setCaption] = useState<string>();
  const attachLabel = window.ogb?.remoteClient?.active
    ? t("teamFiles.upload") + " → " + t("personalInbox.twinDesktop")
    : t("personalInbox.attach");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const current = useRef<AbortController | null>(null);
  async function add() {
    if (current.current) return;
    const request = new AbortController();
    current.current = request;
    setAdding(true);
    setUploadFailed(false);
    try {
      if (await attach(file, caption?.trim() || "", request.signal)) {
        if (!request.signal.aborted) dismiss();
        return;
      }
    } catch {
      if (request.signal.aborted) return;
    } finally {
      if (current.current === request) {
        current.current = null;
        setAdding(false);
      }
    }
    if (!request.signal.aborted) setUploadFailed(true);
  }
  async function transcribe() {
    if (current.current || caption) return;
    const request = new AbortController();
    current.current = request;
    setBusy(true);
    setFailed(false);
    try {
      const words = await captionVoiceFile(file, request.signal);
      if (!request.signal.aborted) setCaption(words);
    } catch {
      if (!request.signal.aborted) setFailed(true);
    } finally {
      if (current.current === request) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  const ref = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  function dismiss() {
    current.current?.abort();
    ref.current?.close();
    close();
  }
  useModalDialog(ref, dismiss);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const audio = player.current!;
    const url = URL.createObjectURL(file);
    audio.src = url;
    return () => {
      current.current?.abort();
      current.current = null;
      audio.pause();
      URL.revokeObjectURL(url);
      if (dialog.open) dialog.close();
    };
  }, [file]);
  useEffect(() => { ref.current?.showModal(); }, [file]);
  return createPortal(
    <dialog ref={ref} aria-label={t("personalInbox.voiceMessage")} onCancel={dismiss}
      className="pointer-events-auto m-auto max-w-[95vw] rounded-2xl bg-app p-4 text-ink shadow-xl backdrop:bg-black/40">
      <div className="space-y-3">
        <p className="font-medium">{t("personalInbox.voiceMessage")}</p>
        <audio controls tabIndex={0} ref={player} className="max-w-full" aria-label={t("personalInbox.voiceMessage")} />
        {tinyEnabled() && <div className="space-y-2">
          {caption !== undefined ? <textarea value={caption} disabled={adding} rows={3} className="w-full rounded-lg border border-hairline bg-app p-2 text-sm"
            aria-label={t("chat.voiceNote.transcript")} onChange={event => setCaption(event.currentTarget.value)} /> :
            <button type="button" className="ui-button" aria-busy={busy} disabled={busy || adding} onClick={() => void transcribe()}>
              TinyASR · {busy ? t("settings.customThemes.loading") : t("chat.voiceNote.transcript")}
            </button>}
          {failed && <p role="alert" className="text-sm">{t("composer.dictation.failed")}</p>}
        </div>}
        {uploadFailed && <p role="alert" className="text-sm">{t("attach.saveFailed")}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="ui-button" onClick={dismiss}>{t("common.cancel")}</button>
          <button type="button" className="ui-button" aria-busy={adding} disabled={adding || busy} onClick={() => void add()}>
            {adding ? t("settings.customThemes.loading") : attachLabel}
          </button>
        </div>
      </div>
    </dialog>, document.body);
}

export function VoiceMessageMic({ className, dictating, toggle, attach, error }: {
  className: string; dictating: boolean; toggle?: () => void;
  attach?: Attach; error(message: string): void;
}) {
  const [preview, setPreview] = useState<File>();
  const microphone = useRef<HTMLButtonElement>(null);
  const [capturing, setCapturing] = useState(false);
  const active = useRef<Capture | null>(null);
  const press = useRef<{ id: number; timer: number } | null>(null);
  const suppressClick = useRef(false);
  const enabled = Boolean(attach && !dictating);
  const discard = useCallback(() => {
    if (press.current) {
      clearTimeout(press.current.timer);
      press.current = null;
      suppressClick.current = true;
    }
    const current = active.current;
    active.current = null;
    if (current) release(current);
    setCapturing(false);
    setPreview(undefined);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const hide = () => { if (document.hidden) discard(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && active.current) discard(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", discard);
    window.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", discard);
      window.removeEventListener("keydown", escape);
      discard();
    };
  }, [discard, enabled]);
  function finish() {
    const capture = active.current;
    if (!capture || capture.stopping) return;
    if (!capture.recorder) { discard(); return; }
    capture.stopping = true;
    release(capture);
  }
  async function start() {
    const mimeType = voiceMessageFormat();
    if (!enabled || active.current || !mimeType || document.hidden) return;
    const capture: Capture = {};
    active.current = capture;
    setCapturing(true);
    const failed = () => {
      if (active.current !== capture) return;
      discard();
      error(t("personalInbox.recordingFailed"));
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (active.current !== capture) { stream.getTracks().forEach(track => track.stop()); return; }
      capture.stream = stream;
      const recorder = capture.recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32000 });
      const chunks: Blob[] = [];
      let bytes = 0;
      recorder.ondataavailable = event => {
        if (active.current !== capture) return;
        if ((bytes += event.data.size) > LIMIT) { failed(); return; }
        chunks.push(event.data);
      };
      recorder.onerror = failed;
      recorder.onstop = () => {
        if (active.current !== capture) return;
        if (!bytes || !capture.stopping) { failed(); return; }
        active.current = null;
        setCapturing(false);
        const name = mimeType.startsWith("audio/mp4") ? "startupbot-voice.m4a" : "startupbot-voice.weba";
        setPreview(new File(chunks, name, { type: mimeType.split(";")[0] }));
      };
      recorder.start(1000);
      capture.timeout = window.setTimeout(finish, 60_000);
    } catch { failed(); }
  }
  const label = capturing ? t("personalInbox.stopRecording") : dictating ? t("composer.dictation.stop") :
    toggle ? t("composer.dictation.start") : t("personalInbox.recordVoice");
  const hint = dictating ? t("composer.dictation.stopHint") :
    t("composer.dictation.hintKey", { keys: isMacPlatform() ? "⌘D" : "Ctrl+D" });
  const recordHint = t("personalInbox.recordVoice") + " (Shift+Enter)";
  return <>
    <button ref={microphone} type="button" data-composer-end="mic"
      aria-label={label}
      aria-keyshortcuts={enabled ? "Shift+Enter" : undefined}
      title={capturing ? label : !enabled ? hint : toggle ? hint + " · " + recordHint : recordHint}
      className={className + (enabled ? " touch-none select-none" : "")}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false || press.current) return;
        suppressClick.current = false;
        if (!enabled || active.current) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        press.current = { id: event.pointerId, timer: window.setTimeout(() => {
          suppressClick.current = true;
          void start();
        }, 400) };
      }}
      onPointerUp={event => {
        if (event.pointerId !== press.current?.id) return;
        clearTimeout(press.current.timer);
        press.current = null;
        if (suppressClick.current) finish();
      }}
      onPointerCancel={event => { if (event.pointerId === press.current?.id) discard(); }}
      onLostPointerCapture={event => { if (event.pointerId === press.current?.id) discard(); }}
      onContextMenu={event => { if (press.current) event.preventDefault(); }}
      onKeyDown={event => {
        if (!enabled || event.key !== "Enter" || !event.shiftKey) return;
        event.preventDefault();
        if (!event.repeat) { if (active.current) finish(); else void start(); }
      }}
      onClick={event => {
        if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return; }
        if (active.current) finish();
        else if (toggle) toggle();
        else void start();
      }}
    >
      {capturing ? <Square size={15} className="animate-pulse fill-current text-danger" /> : <Mic size={16} className="[&_rect]:fill-current" />}
    </button>
    {preview && attach && <Preview file={preview} attach={attach} close={() => {
      setPreview(undefined);
      if (!document.hidden) microphone.current?.focus({ preventScroll: true });
    }} />}
  </>;
}
