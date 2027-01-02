import { useEffect, useLayoutEffect, useRef } from "react";
import { CLOUD_SETUP_HIDDEN, CLOUD_WELCOME_DONE } from "@/lib/cloud-setup";
import { forgetWelcomeDoneHere, saveWelcomeHints, useCloudWelcome } from "@/lib/cloud-welcome";
import { hintSeen, setsUpCloud, type WelcomeViewer } from "@/lib/onboarding";
import { serverRequestScopeRevision } from "@/lib/relay-server";
import { api, type ConfigStatus } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";

/** Outlives the welcome: an end of it that this device kept, because the Cloud could not save it then, reaches the Cloud's record. */
export function WelcomeKeeper({ viewer }: { viewer: WelcomeViewer | null }) {
  const { saved, connected } = useStoreSelector((s) => ({ saved: s.config?.onboarding, connected: s.connected }), sameFields);
  const dispatch = useStoreDispatch();
  const welcome = useCloudWelcome();
  const end = welcome.early.includes(CLOUD_SETUP_HIDDEN) ? CLOUD_SETUP_HIDDEN : CLOUD_WELCOME_DONE;
  const resend = Boolean(welcome.doneHere && setsUpCloud(viewer) && connected && saved);
  const scope = useRef<{ transport: number } | null>(null);
  // Only a committed view owns the keeper. Layout cleanup revokes it before a stale passive effect can continue.
  useLayoutEffect(() => {
    const committed = resend ? { transport: serverRequestScopeRevision() } : null;
    scope.current = committed;
    return () => { if (scope.current === committed) scope.current = null; };
  }, [resend, saved, end, dispatch]);
  useEffect(() => {
    if (!resend || !saved) return;
    let active = true;
    const committed = scope.current;
    const isCurrent = () => Boolean(active && committed && scope.current === committed && committed.transport === serverRequestScopeRevision());
    if (!isCurrent()) return;
    if (hintSeen(saved, end)) {
      forgetWelcomeDoneHere();
      return;
    }
    const reconcile = async () => {
      if (!isCurrent()) return;
      const current = await api<ConfigStatus>("/api/config").catch(() => null);
      if (!isCurrent() || !Array.isArray(current?.onboarding?.hintsSeen)) return;
      const done = hintSeen(current.onboarding, end)
        || await saveWelcomeHints(current.onboarding, [end], dispatch, undefined, isCurrent);
      if (isCurrent() && done) forgetWelcomeDoneHere();
    };
    void reconcile();
    return () => { active = false; };
  }, [resend, saved, end, dispatch]);
  return null;
}
