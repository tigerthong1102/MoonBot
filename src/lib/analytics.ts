// Modified for StartupBot.
import { desktopSwitch, onUsageDataChange, setLocalUsageChoice, usageDataOn, usageEventsMayStart, offTheGrid } from "./usage-data";

export { analyticsOnboardingPassed, remoteIconsAllowed, serverPrivacyArrived, settleAnalyticsChoice, usageDataForcedBy } from "./usage-data";
export const onAnalyticsChange = onUsageDataChange;
export const analyticsConfigured = () => Boolean(desktopSwitch()?.track);
export const analyticsEnabled = () => analyticsConfigured() && usageDataOn() && usageEventsMayStart() && !offTheGrid();

let wanted = false;
let running = false;
let since: number | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

function measure(event?: Event) {
  const now = performance.now();
  const elapsed = since === undefined ? 0 : Math.floor(now - since);
  if (elapsed > 0 && elapsed <= 60000 && analyticsEnabled()) desktopSwitch()?.track?.("desktop_engagement", elapsed);
  since = event?.type !== "blur" && event?.type !== "pagehide" && document.hasFocus() && !document.hidden ? now : undefined;
}

function followSwitch() {
  const enabled = wanted && analyticsEnabled();
  if (running === enabled) return;
  running = enabled;
  if (enabled) {
    desktopSwitch()?.track?.("app_opened");
    measure();
    timer = setInterval(measure, 30000);
    window.addEventListener("focus", measure);
    window.addEventListener("blur", measure);
    window.addEventListener("pagehide", measure);
    window.addEventListener("pageshow", measure);
    document.addEventListener("visibilitychange", measure);
  } else {
    clearInterval(timer);
    since = undefined;
    window.removeEventListener("focus", measure);
    window.removeEventListener("blur", measure);
    window.removeEventListener("pagehide", measure);
    window.removeEventListener("pageshow", measure);
    document.removeEventListener("visibilitychange", measure);
    desktopSwitch()?.track?.("stop");
  }
}
onUsageDataChange(followSwitch);

export function setAnalyticsEnabled(enabled: boolean) {
  wanted ||= enabled;
  void setLocalUsageChoice(enabled).then(followSwitch);
}

export async function initAnalytics() {
  wanted = true;
  followSwitch();
}

export function analyticsSurface(): "local" | "server" {
  return globalThis.window?.ogb?.environments ? "local" : "server";
}

export function track(event: string, _props?: Record<string, unknown>) {
  if (running && analyticsEnabled()) desktopSwitch()?.track?.(event);
}

const GATE_KEY = "omb-email-gate";
export function emailGateDone(): boolean {
  return Boolean(localStorage.getItem(GATE_KEY));
}
export function setEmailGateDone(status: "submitted" | "skipped") {
  localStorage.setItem(GATE_KEY, status);
}
