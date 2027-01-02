import { useEffect, useState } from "react";
import { openChatLink } from "@/components/ThreadRefs";
import { connectorLinkTarget, shopSearchFromLink } from "@/lib/business-link";
import { watchProfileLinks } from "@/lib/leave-business-profile";
import { replaceUrl } from "@/lib/replace-url";
import { useShowThreads } from "@/lib/thread-preferences";
import { takeThreadLinkFromLocation } from "@/lib/thread-refs";
import { openThread, type Action, type AppState, type ThreadTarget } from "@/state/store";

type ExternalLinkSource = AppState | { hydrated?: boolean; read: () => AppState };
const readState = (source: ExternalLinkSource): AppState => ("read" in source ? source.read() : source);

function conversationId(hash: string) {
  return /^#conversation=([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/.exec(hash)?.[1];
}

function appSearch(hash: string) {
  return shopSearchFromLink(hash) ?? (window.location.pathname === "/" && connectorLinkTarget(hash) ? hash : undefined);
}

export function useExternalChatLinks(source: ExternalLinkSource, dispatch: (action: Action) => void, openApp?: (search: string) => void): void {
  const [link, setLink] = useState<string | null>(null);
  const showThreads = useShowThreads();
  const hydrated = source.hydrated === true;
  const enterApp = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && hydrated ? openApp : undefined;
  useEffect(() => {
    const fromAddress = takeThreadLinkFromLocation();
    if (fromAddress) setLink(fromAddress);
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1") return window.ogb?.onChatLink?.(setLink);
    return watchProfileLinks(hash => !!conversationId(hash) || !!(enterApp && appSearch(hash)), hash => {
      const search = hash && enterApp && appSearch(hash);
      if (!search || !enterApp) return setLink(hash);
      replaceUrl(window.location.pathname + window.location.search);
      setLink(null);
      enterApp(search);
    });
  }, [enterApp]);
  useEffect(() => {
    if (!link || !hydrated) return;
    const state = readState(source);
    const conversation = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && conversationId(link);
    if (conversation) {
      if (!state.config?.profile?.email || window.location.hash !== link) return;
      replaceUrl(window.location.pathname + window.location.search);
    }
    setLink(null);
    if (state.appSettingsOpen) dispatch({ type: "toggleAppSettings", open: false });
    if (state.shortcutsOpen) dispatch({ type: "toggleShortcuts", open: false });
    if (conversation) openThread(dispatch, { botId: "", threadId: conversation }, state, showThreads);
    else openChatLink(dispatch, link, state, showThreads);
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
