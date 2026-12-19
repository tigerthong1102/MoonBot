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
