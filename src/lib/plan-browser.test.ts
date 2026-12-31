import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocale, setLocale } from "./i18n";
import { planBrowser } from "./plan-browser";

const origin = "https://billing-test.startupbot.ai";
const onFailure = vi.fn();

beforeEach(() => {
  vi.stubEnv("VITE_STARTUPBOT_AI_BILLING_ORIGIN", origin);
  vi.stubEnv("VITE_STARTUPBOT_AI_PILOT", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  onFailure.mockClear();
  setLocale("en");
});

describe("the personal AI plan shortcut", () => {
  it("opens only on request and leaves the browser's session and referrer behind", async () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open, location: { href: "https://example.test/?email=test@example.test#session" } });
    const link = planBrowser({}, true, onFailure);
    expect(link?.url.hostname).toBe("billing-test.startupbot.ai");
    expect(open).not.toHaveBeenCalled();
    for (const [language, expected] of [["vi-VN", "vi"], ["en", "en"], ["fa", "en"]] as const) {
      await loadLocale(language);
      planBrowser({}, true, onFailure)!.open();
      expect(open).toHaveBeenCalledExactlyOnceWith(`${origin}/?lang=${expected}#plans`, "_blank", "noopener,noreferrer");
      open.mockClear();
    }
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("uses the desktop bridge and reports failures without retrying or starting checkout", async () => {
    const openExternal = vi.fn().mockRejectedValueOnce(new Error("private details"));
    const open = vi.fn();
    vi.stubGlobal("window", { ogb: { companion: {}, openExternal }, open });
    const link = planBrowser({}, true, onFailure);
    expect(openExternal).not.toHaveBeenCalled();
    link!.open();
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledExactlyOnceWith("Could not open your browser. Please try again."));
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${origin}/?lang=en#plans`);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the separate billing history without leaking data or changing the plan link", () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", { ogb: { companion: {}, openExternal } });
    const link = planBrowser({}, true, onFailure)!;
    link.openBilling();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(origin + "/?lang=en#billing");
    expect(link.url.href).toBe(origin + "/?lang=en#plans");
  });

  it("opens the pinned credit page in the account language without exposing any account identifiers", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", { ogb: { companion: {}, openExternal } });
    vi.stubEnv("VITE_STARTUPBOT_AI_BILLING_ORIGIN", "https://billing.startupbot.ai");
    for (const [locale, language] of [["vi-VN", "vi"], ["en", "en"], ["fr", "en"]] as const) {
      await loadLocale(locale);
      const portal = planBrowser({}, true, onFailure, "private-session")!;
      portal.openCredits();
      expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://app.startupbot.ai/billing?lang=" + language + "#credits");
      expect(portal.billingUrl.hash).toBe("#billing");
      expect(portal.url.hash).toBe("#plans");
      openExternal.mockClear();
    }
  });

  it("waits for a personal workspace, local desktop and owner access", () => {
    vi.stubGlobal("window", {});
    expect(planBrowser(null, true, onFailure)).toBeUndefined();
    expect(planBrowser({}, false, onFailure)).toBeUndefined();
    expect(planBrowser({ team: { id: "fixture", name: "" } }, true, onFailure)).toBeUndefined();
    expect(planBrowser({ cloudHome: true }, true, onFailure)).toBeUndefined();
    for (const ogb of [{}, { companion: {}, remoteClient: { active: true } }]) {
      vi.stubGlobal("window", { ogb });
      expect(planBrowser({}, true, onFailure)).toBeUndefined();
    }
  });
});

it("keeps hosted app work in place and reuses its isolated billing tab", async () => {
  const anchor = { click: vi.fn(), href: "", target: "", referrerPolicy: "", rel: "" };
  const tab = {
    closed: false, focus: vi.fn(), postMessage: vi.fn(), close: vi.fn(), opener: {},
    document: { createElement: () => anchor, body: { append: vi.fn() } },
  };
  const open = vi.fn(() => tab);
  vi.stubGlobal("window", { open, location: { origin: "https://app.startupbot.ai" } });
  expect(planBrowser({}, true, onFailure)).toBeUndefined();
  const link = planBrowser({}, true, onFailure, "private-session")!;
  link.open();
  expect(tab.opener).toBeNull();
  expect(anchor.href).toBe(origin + "/?lang=en&entry=web#plans");
  expect(anchor.referrerPolicy).toBe("no-referrer");
  expect(anchor.rel).toContain("noreferrer");
  expect(anchor.click).toHaveBeenCalledTimes(1);
  link.openBilling();
  expect(open).toHaveBeenCalledTimes(1);
  expect(tab.focus).toHaveBeenCalledTimes(1);
  expect(tab.postMessage).toHaveBeenCalledWith({ type: "startupbot-billing-section", section: "#billing", lang: "en" }, origin);
  await loadLocale("vi-VN");
  const vietnamese = planBrowser({}, true, onFailure, "private-session")!;
  vietnamese.open();
  vietnamese.openBilling();
  await loadLocale("fa");
  planBrowser({}, true, onFailure, "private-session")!.openBilling();
  setLocale("en");
  planBrowser({}, true, onFailure, "private-session")!.open();
  expect(tab.postMessage.mock.calls).toEqual([
    [{ type: "startupbot-billing-section", section: "#billing", lang: "en" }, origin],
    [{ type: "startupbot-billing-section", section: "#plans", lang: "vi" }, origin],
    [{ type: "startupbot-billing-section", section: "#billing", lang: "vi" }, origin],
    [{ type: "startupbot-billing-section", section: "#billing", lang: "en" }, origin],
    [{ type: "startupbot-billing-section", section: "#plans", lang: "en" }, origin],
  ]);
  expect(open).toHaveBeenCalledOnce();
  expect(anchor.click).toHaveBeenCalledOnce();
  const other = { ...tab, opener: {}, postMessage: vi.fn() };
  open.mockReturnValueOnce(other);
  planBrowser({}, true, onFailure, "next-session")!.openBilling();
  expect(open).toHaveBeenCalledTimes(2);
  expect(tab.postMessage).toHaveBeenCalledTimes(5);
  expect(other.postMessage).not.toHaveBeenCalled();
  expect(other.opener).toBeNull();
  expect(anchor.href).toBe(origin + "/?lang=en&entry=web#billing");
  other.closed = true;
  tab.closed = true;
  vi.stubEnv("VITE_STARTUPBOT_AI_BILLING_ORIGIN", "https://app.startupbot.ai");
  expect(planBrowser({}, true, onFailure)).toBeUndefined();
  const app = planBrowser({}, true, onFailure, "private-session")!;
  expect(app.url.href).toBe("https://app.startupbot.ai/billing?lang=en&entry=web#plans");
  expect(app.billingUrl.href).toBe("https://app.startupbot.ai/billing?lang=en&entry=web#billing");
  expect(app.creditsUrl.href).toBe("https://app.startupbot.ai/billing?lang=en&entry=web#credits");
});

it("reports blocked tabs and does not send a browser session on fallback", () => {
  const open = vi.fn(() => null);
  vi.stubGlobal("window", { open, location: { origin: "https://app.startupbot.ai" } });
  planBrowser({}, true, onFailure, "another-session")!.openBilling();
  expect(open).toHaveBeenCalledExactlyOnceWith("about:blank", "_blank");
  expect(onFailure).toHaveBeenCalledTimes(1);
});
