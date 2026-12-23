// Modified for StartupBot.
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
});

it("waits for explicit opt-in and server privacy and passes only event names", async () => {
  const track = vi.fn();
  let saved: boolean | null = null;
  const desktopAnalytics = { track, enabled: () => saved, set: async (value: boolean) => { saved = value; } };
  Object.assign(window, { ogb: { desktopAnalytics } });
  const analytics = await import("./analytics");
  localStorage.setItem("omb-analytics-opt-out", "0");
  await analytics.initAnalytics();
  analytics.analyticsOnboardingPassed();
  analytics.track("message_sent");
  expect(track).not.toHaveBeenCalled();
  analytics.serverPrivacyArrived(undefined);
  expect(track).not.toHaveBeenCalled();
  analytics.setAnalyticsEnabled(true);
  await analytics.initAnalytics();
  analytics.track("message_sent", { text: "private prompt", url: "https://private.invalid" });
  analytics.setAnalyticsEnabled(false);
  analytics.track("message_sent");
  expect(track.mock.calls).toEqual([["app_opened"], ["message_sent"], ["stop"]]);
  expect(saved).toBe(false);
  Reflect.deleteProperty(window, "ogb");
});

it("does not collect from a browser or remote page without a local bridge", async () => {
  const analytics = await import("./analytics");
  analytics.serverPrivacyArrived(undefined);
  analytics.setAnalyticsEnabled(true);
  await analytics.initAnalytics();
  expect(analytics.analyticsEnabled()).toBe(false);
});

it("flushes foreground intervals once and skips hidden, sleep and revoked time", async () => {
  vi.useFakeTimers();
  let now = 0;
  const track = vi.fn();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.assign(window, { ogb: { desktopAnalytics: { track, enabled: () => null, set: async () => {} } } });
  const analytics = await import("./analytics");
  try {
    await analytics.initAnalytics();
    analytics.analyticsOnboardingPassed();
    analytics.serverPrivacyArrived(undefined);
    analytics.setAnalyticsEnabled(true);
    await analytics.initAnalytics();
    now = 30000;
    vi.advanceTimersByTime(30000);
    now += 1240;
    window.dispatchEvent(new Event("pagehide"));
    now += 5000;
    window.dispatchEvent(new Event("pageshow"));
    now += 1500;
    window.dispatchEvent(new Event("blur"));
    now += 10000;
    window.dispatchEvent(new Event("focus"));
    now += 900000;
    vi.advanceTimersByTime(30000);
    analytics.setAnalyticsEnabled(false);
    now += 2000;
    window.dispatchEvent(new Event("pagehide"));
    expect(track.mock.calls).toEqual([
      ["app_opened"], ["desktop_engagement", 30000], ["desktop_engagement", 1240],
      ["desktop_engagement", 1500], ["stop"],
    ]);
  } finally {
    analytics.setAnalyticsEnabled(false);
    vi.restoreAllMocks();
    vi.useRealTimers();
    Reflect.deleteProperty(window, "ogb");
  }
});
