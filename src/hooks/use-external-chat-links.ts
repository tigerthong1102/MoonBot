import { useEffect, useState } from "react";
import { openChatLink } from "@/components/ThreadRefs";
import { useShowThreads } from "@/lib/thread-preferences";
import { takeThreadLinkFromLocation } from "@/lib/thread-refs";
import { openThread, type Action, type AppState, type ThreadTarget } from "@/state/store";

type ExternalLinkSource = AppState | { hydrated?: boolean; read: () => AppState };
const readState = (source: ExternalLinkSource): AppState => ("read" in source ? source.read() : source);

export function useExternalChatLinks(source: ExternalLinkSource, dispatch: (action: Action) => void): void {
  const [conversation, setConversation] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const showThreads = useShowThreads();
  const hydrated = source.hydrated === true;
  useEffect(() => {
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1") return;
    function syncAddress() {
      const match = /^#conversation=([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/.exec(window.location.hash);
      setConversation(match?.[1] ?? null);
    }
    syncAddress();
    window.addEventListener("hashchange", syncAddress);
    return () => window.removeEventListener("hashchange", syncAddress);
  }, []);
  useEffect(() => {
    if (!conversation || !hydrated || window.location.hash !== "#conversation=" + conversation) return;
    const state = readState(source);
    if (!state.config?.profile?.email) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    setConversation(null);
    if (state.appSettingsOpen) dispatch({ type: "toggleAppSettings", open: false });
    openThread(dispatch, { botId: "", threadId: conversation }, state, showThreads);
  }, [conversation, hydrated, source, showThreads, dispatch]);
  useEffect(() => {
    const fromAddress = takeThreadLinkFromLocation();
    if (fromAddress) setLink(fromAddress);
    return window.ogb?.onChatLink?.(setLink);
  }, []);
  useEffect(() => {
    if (!link || !hydrated) return;
    const state = readState(source);
    setLink(null);
    if (state.appSettingsOpen) dispatch({ type: "toggleAppSettings", open: false });
    if (state.shortcutsOpen) dispatch({ type: "toggleShortcuts", open: false });
    openChatLink(dispatch, link, state, showThreads);
  }, [link, hydrated, source, showThreads, dispatch]);
}

/** A click on a notification main showed brought this page up, maybe a page just loaded for it. */
export function useDesktopNotificationOpens(source: ExternalLinkSource, dispatch: (action: Action) => void): void {
  const [target, setTarget] = useState<ThreadTarget | null>(null);
  const showThreads = useShowThreads();
  const hydrated = source.hydrated === true;
  useEffect(() => window.ogb?.desktopNotifications?.onOpen(setTarget), []);
  useEffect(() => {
    if (!target || !hydrated) return;
    const state = readState(source);
    setTarget(null);
    openThread(dispatch, target, state, showThreads);
  }, [target, hydrated, source, showThreads, dispatch]);
}
