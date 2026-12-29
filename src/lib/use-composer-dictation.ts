import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDesktopCapabilities } from "@/components/DesktopCapabilities";
import { withOpenSettings } from "@/components/OpenSystemSettings";
import { useStoreSelector } from "@/state/store-select";
import { useOnCall } from "./call";
import { activeLocale, t } from "./i18n";
import { speechLanguage, startVoice } from "./browser-voice";
import { listensHere, recordsClips, speechBridge } from "./speech";

export function useComposerDictation({ draftId, text, onText }: {
  draftId: string;
  text: string;
  onText: (text: string) => void;
}) {
  const { capabilities } = useDesktopCapabilities();
  const config = useStoreSelector((state) => state.config);
  const onCall = useOnCall();
  // A Take turns call shown beside the composer owns the speech helper while it runs.
  const ready = listensHere(capabilities, config) && onCall === null;
  const configNow = useRef(config);
  configNow.current = config;
  const [recording, setRecording] = useState(false);
  const [speechError, setSpeechError] = useState<ReactNode>(null);
  const draft = useRef({ id: draftId, text });
  draft.current = { id: draftId, text };
  const session = useRef({ draftId: "", base: "", browser: false });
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
      const action = startVoice("native", {
        continuous:true, status:()=>{}, preview:update,
        transcript(words){ update(words); stop(); },
        error(reason){
          stop();
          setSpeechError(t(reason === "permission" ? "browserVoice.permission" : reason === "empty" ? "browserVoice.empty" : "browserVoice.unavailable"));
        },
      });
      finish.current = action.finish;
      cancel.current = () => { active = false; action.cancel(); };
      const hide = () => { if (document.hidden) stop(); };
      const logout = (event:StorageEvent) => { if (!event.key || event.key==="startupbot.web.session") stop(); };
      window.addEventListener("storage", logout);
      window.addEventListener("pagehide", stop);
      document.addEventListener("visibilitychange", hide);
      return () => {
        active = false;
        action.cancel();
        finish.current = cancel.current = null;
        window.removeEventListener("storage", logout);
        window.removeEventListener("pagehide", stop);
        document.removeEventListener("visibilitychange", hide);
      };
    }
    const bridge = speechBridge(configNow.current);
    if (!bridge) { setRecording(false); return; }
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
        // A refused permission comes with a way to the pane that grants it.
        setSpeechError(message ?? (reason === "speech-not-authorized" ? withOpenSettings(t("composer.dictation.permission"), "speech")
          : t(reason === "dictation-disabled" ? "composer.dictation.disabled"
            : reason === "speech-language-missing" ? "composer.dictation.languageMissing" : "composer.dictation.failed")));
      }
    });
    const start = recordsClips(bridge) ? bridge.speechStart() : bridge.speechStart({ fallbackLanguage: speechLanguage(activeLocale()) });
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
  }, [recording, draftId, onText, stop]);

  const toggle = () => {
    if (recording) {
      if (finish.current) finish.current();
      else stop();
    } else if (!ready || !speechBridge(config)) {
      setSpeechError(t("composer.dictation.unavailable"));
    } else {
      session.current = { draftId, base: text, browser: false };
      setRecording(true);
    }
  };
  const startBrowser = () => {
    if (recording || onCall !== null) return;
    session.current = { draftId, base: text, browser: true };
    setRecording(true);
  };
  return { recording, ready, speechError, dismissSpeechError: () => setSpeechError(null), toggle, stop, startBrowser };
}
