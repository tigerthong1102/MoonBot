import { useEffect, useSyncExternalStore } from "react";
import { useOnCall } from "./call";
import { isLiveCallRunning, useLiveMedia, type LiveMediaPhase } from "./live-call-media";
import { composerListening, observeComposerListening } from "./speech";

export function callInProgress(onCall: string | null, phase: LiveMediaPhase): boolean {
  return onCall !== null || isLiveCallRunning(phase);
}

export function useReportCallPresence(): void {
  const onCall = useOnCall();
  const { phase } = useLiveMedia();
  const dictating = useSyncExternalStore(observeComposerListening, composerListening);
  const active = dictating || callInProgress(onCall, phase);
  useEffect(() => {
    void window.ogb?.callActive?.(active);
  }, [active]);
}
