import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDesktopCapabilities } from "@/components/DesktopCapabilities";
import { withOpenSettings } from "@/components/OpenSystemSettings";
import { useStoreSelector } from "@/state/store-select";
import { useOnCall } from "./call";
import { activeLocale, t } from "./i18n";
import { speechLanguage, startVoice } from "./browser-voice";
import { startTinyDictation, tinyEnabled, tinyLanguage, tinySystemTag } from "./tiny-dictation";
import { listensHere, recordsClips, registerComposerListening, scribeChosen, speechBridge } from "./speech";

export function useComposerDictation({ draftId, text, onText, onPhase }: {
  draftId: string;
  text: string;
  onText: (text: string) => void;
  onPhase?: (phase: "preparing" | "listening") => void;
}) {
  const { capabilities } = useDesktopCapabilities();
  const config = useStoreSelector((state) => state.config);
  const onCall = useOnCall();
  // A Take turns call shown beside the composer owns the speech helper while it runs.
  const ready = onCall === null && (listensHere(capabilities, config)
    || (tinyEnabled() && !scribeChosen(config)));
  const configNow = useRef(config);
  configNow.current = config;
  const [recording, setRecording] = useState(false);
  const [speechError, setSpeechError] = useState<ReactNode>(null);
  const draft = useRef({ id: draftId, text });
  draft.current = { id: draftId, text };
  const session = useRef({ draftId: "", base: "", browser: false, config });
  const cancel = useRef<(() => void) | null>(null);
  const finish = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    cancel.current?.();
    setRecording(false);
  }, []);

  useEffect(() => {
    if (!recording) return;
    // Chosen once per recording, so a voice change mid-recording cannot stop or insert through another bridge.
    if (session.current.draftId !== draftId) {
      setSpeechError(null);
      setRecording(false);
      return;
    }
    setSpeechError(null);
    const base = session.current.base;
    let lastText = base;
    let active = true;
    const update = (words:string) => {
      if (!active || draft.current.id !== draftId) return;
      if (draft.current.text !== lastText) { stop(); return; }
      if (typeof words !== "string" || !words.trim()) return;
      const next = base ? `${base}${/\s$/.test(base) ? "" : " "}${words}` : words;
      if (next === lastText) return;
      lastText = draft.current.text = next;
      onText(next);
    };
    if (session.current.browser) {
      const preview = (words: string) => {
        if (words) return update(words);
        if (!active || draft.current.id !== draftId || draft.current.text !== lastText || lastText === base) return;
        lastText = draft.current.text = base;
        onText(base);
      };
      let confirmed = "";
      const action = startVoice("native", {
        continuous:true, status:()=>{}, preview,
        confirmedSpeech(words){ confirmed = words; },
        transcript(words){ update(words); stop(); },
        error(reason){
          preview(confirmed);
          stop();
          setSpeechError(t(reason === "permission" ? "browserVoice.permission" : reason === "empty" ? "browserVoice.empty" : "browserVoice.unavailable"));
        },
      });
      finish.current = action.finish;
      cancel.current = () => { active = false; action.cancel(); };
      const discard = () => { preview(""); stop(); };
      const hide = () => { if (document.hidden) discard(); };
      const logout = (event:StorageEvent) => { if (!event.key || event.key==="startupbot.web.session") discard(); };
      window.addEventListener("storage", logout);
      window.addEventListener("pagehide", discard);
      document.addEventListener("visibilitychange", hide);
      return () => {
        active = false;
        action.cancel();
        finish.current = cancel.current = null;
        window.removeEventListener("storage", logout);
        window.removeEventListener("pagehide", discard);
        document.removeEventListener("visibilitychange", hide);
      };
    }
    const initialConfig = session.current.config;
    const useTiny = tinyEnabled() && !scribeChosen(initialConfig);
    if (useTiny && document.hidden) {
      setRecording(false);
      return;
    }
    const spoken = useTiny ? tinyLanguage() : "";
    const initialBridge = spoken ? window.ogb : speechBridge(initialConfig);
    let cleanup: (() => void) | undefined;
    function fallback() {
      if (!active) return;
      setSpeechError(null);
      cleanup = previous();
    }
    function previous() {
      const bridge = initialBridge;
      const routeChanged = !spoken && (bridge !== speechBridge(configNow.current) ||
        (recordsClips(bridge) && initialConfig !== configNow.current));
      const available = spoken
        ? capabilities.dictation.available && ["apple-speech", "windows-speech"].includes(capabilities.dictation.engine)
        : listensHere(capabilities, configNow.current);
      if (!bridge || !available || routeChanged) {
        setSpeechError(t("composer.dictation.unavailable"));
        setRecording(false);
        return;
      }
      const cancelSession = () => {
        if (!active) return;
        active = false;
        void bridge.speechStop();
        setRecording(false);
      };
      cancel.current = cancelSession;
      let finishing = false;
      finish.current = bridge.speechFinish ? () => {
        if (finishing || !active) return;
        finishing = true;
        void bridge.speechFinish?.().catch(() => {
          if (!active) return;
          cancelSession();
          setSpeechError(t("composer.dictation.failed"));
        });
      } : null;
      const offTranscript = bridge.onSpeechTranscript((line) => update(line.text ?? ""));
      const offEnd = bridge.onSpeechEnd(({ code, reason, message }) => {
        if (!active || draft.current.id !== draftId) return;
        active = false;
        setRecording(false);
        if (code === 2) {
          setSpeechError(t("composer.dictation.macOnly"));
        } else if (code === 1) {
          setSpeechError(message ?? (reason === "speech-not-authorized" ? withOpenSettings(t("composer.dictation.permission"), "speech")
            : t(reason === "dictation-disabled" ? "composer.dictation.disabled"
              : reason !== "speech-language-missing" ? "composer.dictation.failed"
              : !spoken && window.ogb?.platform === "win32" ? "composer.dictation.languageMissing" : "browserVoice.unavailable")));
        }
      });
      const start = recordsClips(bridge) ? bridge.speechStart() : bridge.speechStart({
        fallbackLanguage: speechLanguage(tinySystemTag(spoken), activeLocale()),
        ...(spoken ? { explicitLanguage: true } : {}),
      });
      if (useTiny && active) onPhase?.("listening");
      void start.catch(() => {
        if (!active) return;
        cancelSession();
        setSpeechError(t("composer.dictation.failed"));
      });
      return () => {
        if (cancel.current === cancelSession) cancel.current = null;
        finish.current = null;
        offTranscript();
        offEnd();
        if (active) {
          active = false;
          void bridge.speechStop();
        }
      };
    }
    const unregister = registerComposerListening(() => {
      active = false;
      setSpeechError(null);
      setRecording(false);
    });
    const hide = () => { if (document.hidden) stop(); };
    let task: ReturnType<typeof startTinyDictation> | undefined;
    if (useTiny) {
      window.addEventListener("pagehide", stop);
      document.addEventListener("visibilitychange", hide);
      onPhase?.("preparing");
      try {
        setSpeechError("TinyASR · " + t("settings.customThemes.loading"));
        task = startTinyDictation(activeLocale(), {
          fallback, update,
          ready: () => {
            if (!active) return;
            setSpeechError(null);
            onPhase?.("listening");
          },
          end: failed => {
            if (!active) return;
            setSpeechError(failed ? t("composer.dictation.failed") : null);
            setRecording(false);
          },
        });
        finish.current = task.finish;
        cancel.current = () => { active = false; task?.cancel(); setSpeechError(null); };
      } catch {
        fallback();
      }
    } else {
      fallback();
    }
    return () => {
      unregister();
      if (useTiny) {
        window.removeEventListener("pagehide", stop);
        document.removeEventListener("visibilitychange", hide);
      }
      task?.cancel();
      cleanup?.();
      active = false;
      finish.current = cancel.current = null;
    };
  }, [recording, draftId, onText, onPhase, stop]);

  const toggle = () => {
    if (recording) {
      if (finish.current) finish.current();
      else stop();
    } else if (!ready || (document.hidden && tinyEnabled() && !scribeChosen(configNow.current))) {
      setSpeechError(t("composer.dictation.unavailable"));
    } else {
      session.current = { draftId, base: text, browser: false, config };
      setRecording(true);
    }
  };
  const startBrowser = () => {
    if (recording || onCall !== null) return;
    session.current = { draftId, base: text, browser: true, config };
    setRecording(true);
  };
  return { recording, ready, speechError, dismissSpeechError: () => setSpeechError(null), toggle, stop, startBrowser };
}
