import { useEffect, useLayoutEffect, useRef } from "react";
import type { ForkPanelAction, ForkPanelState } from "@/state/fork-panel";
import { threadPagesNewestFirst } from "@/state/message-history";

// Hosted rooms receive snapshot invalidations instead of desktop message frames.
export function useWebPanelSync(panel: ForkPanelState | null | undefined, tasks: unknown, dispatch: (action: ForkPanelAction) => void) {
  const ready = panel && !panel.loading && !panel.loadFailed && !panel.olderPending;
  const current = useRef(panel);
  useLayoutEffect(() => { current.current = panel; }, [panel]);
  const loadId = panel?.loadId;
  useEffect(() => {
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" || !ready || !tasks) return;
    const opened = current.current;
    if (!opened || opened.loadId !== loadId) return;
    const { threadId } = opened;
    let cancelled = false;
    const refresh = async () => {
      const held = new Set(opened.messages.map(m => m.id));
      for await (const page of threadPagesNewestFirst(threadId)) {
        if (cancelled) return;
        if (!page.hasMore || held.has(page.messages[0]?.id ?? "")) {
          dispatch({ type: "forkPanelRefresh", threadId, loadId: opened.loadId, held, page });
          return;
        }
      }
    };
    void refresh().catch(() => { /* Keep the last good page until the next snapshot. */ });
    return () => { cancelled = true; };
  }, [dispatch, loadId, ready, tasks]);
}
