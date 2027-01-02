import { useEffect } from "react";
import { CLOUD_SETUP_HIDDEN, CLOUD_WELCOME_DONE } from "@/lib/cloud-setup";
import { forgetWelcomeDoneHere, saveWelcomeHints, useCloudWelcome } from "@/lib/cloud-welcome";
import { hintSeen, type WelcomeViewer } from "@/lib/onboarding";
import { api, type ConfigStatus } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";

/** Outlives the welcome: an end of it that this device kept, because the Cloud could not save it then, reaches the Cloud's record. */
export function WelcomeKeeper({ viewer }: { viewer: WelcomeViewer | null }) {
  const { saved, connected } = useStoreSelector((s) => ({ saved: s.config?.onboarding, connected: s.connected }), sameFields);
  const dispatch = useStoreDispatch();
  const welcome = useCloudWelcome();
  const end = welcome.early.includes(CLOUD_SETUP_HIDDEN) ? CLOUD_SETUP_HIDDEN : CLOUD_WELCOME_DONE;
  const resend = Boolean(welcome.doneHere && viewer?.cloudHome && viewer.canSave && connected && saved);
  useEffect(() => {
    if (!resend || !saved) return;
    if (hintSeen(saved, end)) {
      forgetWelcomeDoneHere();
      return;
    }
    let active = true;
    const reconcile = async () => {
      const current = await api<ConfigStatus>("/api/config").catch(() => null);
      if (!active || !Array.isArray(current?.onboarding?.hintsSeen)) return;
      const done = hintSeen(current.onboarding, end)
        || await saveWelcomeHints(current.onboarding, [end], dispatch);
      if (active && done) forgetWelcomeDoneHere();
    };
    void reconcile();
    return () => { active = false; };
  }, [resend, saved, end, dispatch]);
  return null;
}
