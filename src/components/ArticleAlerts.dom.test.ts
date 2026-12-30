// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, vi, it, expect } from "vitest";
import prompts from "../../shared/discovery/prompts.json";
import { questionGuidance, twinHint } from "./TwinSuggestions";
import { serverPrivacyArrived } from "@/lib/usage-data";
import { ArticleAlerts } from "./ArticleAlerts";
import { UpdatePrivacy } from "./UpdatePrivacy";
import { UpdateChoices } from "./UpdateChoices";
import { loadLocale, setLocale, t } from "@/lib/i18n";
import type { Profile } from "@/lib/discovery";

const story = { title: "New release", href: "https://news.startupbot.ai/en/news/new-release/" };
const profile: Profile = {
  owner: "test",
  revision: "",
  settings: { enabled: false, dismissed: false, alerts: false, learn: false, measure: false, follow: [], mute: [] },
};
let root: Root;
let host: HTMLDivElement;
let change: () => void;
const discovery = vi.fn();
const permission = vi.fn(async () => "granted");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ogb", {
    personalAccount: {
      discovery,
      onChange: (f: () => void) => {
        change = f;
        return () => {};
      },
    },
  });
  vi.stubGlobal("Notification", { permission: "default", requestPermission: permission });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  setLocale("en");
  serverPrivacyArrived(undefined);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  discovery.mockReset();
  permission.mockClear();
});

function choices(p = profile) {
  const save = vi.fn();
  act(() => root.render(createElement(UpdateChoices, { profile: p, busy: false, close: vi.fn(), save })));
  return save;
}
function click(selector: string) {
  act(() => host.querySelector<HTMLElement>(selector)!.click());
}
it.each([false, true])("keeps late privacy confirmations separate from a new draft (edited: %s)", async edited => {
  const pending = Promise.withResolvers<{ ok: true }>();
  const before = { ...profile, revision: "1", settings: { ...profile.settings, enabled: true, learn: true, measure: true } };
  const after: Profile = { ...profile, revision: "2", settings: { ...profile.settings, enabled: true, follow: ["coding"] } };
  const boxes = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).slice(-2);
  const writes: unknown[] = [];
  let current: Profile = before;
  discovery.mockImplementation(async body => {
    if (body.action === "profile") return current;
    writes.push(body);
    return writes.length === 1 ? pending.promise : { ok: true };
  });
  await act(async () => root.render(createElement(UpdatePrivacy)));
  click("button[aria-expanded]");
  click('[aria-label="Follow · Coding"]');
  act(() => boxes().forEach(box => box.click()));
  click(".ui-button-primary");
  await act(async () => { await vi.advanceTimersByTimeAsync(15_001); });
  const refresh = () => Array.from(host.querySelectorAll("button")).find(item => item.textContent === t("personalUpdates.refreshPreferences"));
  expect(refresh()).toBeTruthy();
  const robotics = () => host.querySelector<HTMLButtonElement>('[aria-label="Follow · Robotics"]')!;
  robotics().focus();
  if (edited) click('[aria-label="Follow · Robotics"]');
  current = after;
  await act(async () => pending.resolve({ ok: true }));
  if (edited) {
    expect(host.querySelector('[aria-label="Follow · Robotics"]')?.getAttribute("aria-pressed")).toBe("true");
  } else {
    expect(boxes().map(box => box.checked)).toEqual([false, false]);
    expect(host.querySelector('[aria-label="Follow · Coding"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(robotics());
    click('[aria-label="Follow · Robotics"]');
  }
  await act(async () => host.querySelector<HTMLButtonElement>(".ui-button-primary")!.click());
  expect(writes[0]).toMatchObject({ revision: "1", preferences: { learn: false, measure: false, follow: ["coding"] } });
  if (edited) {
    expect(writes).toHaveLength(1);
    await act(async () => refresh()!.click());
    expect(boxes().map(box => box.checked)).toEqual([false, false]);
    expect(host.querySelector('[aria-label="Follow · Coding"]')?.getAttribute("aria-pressed")).toBe("true");
  } else expect(writes[1]).toMatchObject({ revision: "2", preferences: { learn: false, measure: false, follow: ["coding", "robotics"] } });
});

it("ignores a previous account's late acknowledgement in privacy settings", async () => {
  let active = profile;
  const pending = Promise.withResolvers<{ ok: true }>();
  discovery.mockImplementation(body => body.action === "profile" ? active : pending.promise);
  await act(async () => root.render(createElement(UpdatePrivacy)));
  click("button[aria-expanded]");
  click(".ui-button-primary");
  await act(async () => { await vi.advanceTimersByTimeAsync(15_001); });
  active = { ...profile, owner: "second" };
  await act(async () => change());
  click("button[aria-expanded]");
  click('[aria-label="Follow · Robotics"]');
  const calls = discovery.mock.calls.length;
  await act(async () => pending.resolve({ ok: true }));
  expect(discovery).toHaveBeenCalledTimes(calls);
  expect(host.querySelector('[aria-label="Follow · Robotics"]')?.getAttribute("aria-pressed")).toBe("true");
});

it("only the explicit save requests OS permission, independent of activity consent", () => {
  const save = choices();
  click('[aria-label="Follow · Coding"]');
  expect(host.querySelector<HTMLInputElement>("input")!.checked).toBe(true);
  expect(permission).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  click(".ui-button-primary");
  expect(permission).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith("save", {
    questions: false,
    less: [],
    alerts: true,
    learn: false,
    measure: false,
    follow: ["coding"],
    mute: [],
  });
});
it("respects declining alerts even when the reader adds other topics", () => {
  const save = choices();
  click('[aria-label="Follow · Coding"]');
  click("input");
  click('[aria-label="Follow · Robotics"]');
  click(".ui-button-primary");
  expect(permission).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith("save", expect.objectContaining({ alerts: false, follow: ["coding", "robotics"] }));
});
it("a subscriber who previously declined is not prompted again on edit", () => {
  const save = choices({ ...profile, settings: { ...profile.settings, enabled: true, follow: ["skills"] } });
  click('[aria-label="Follow · Robotics"]');
  click(".ui-button-primary");
  expect(permission).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith("save", expect.objectContaining({ alerts: false }));
});
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const banner = () => document.querySelector<HTMLAnchorElement>("[role=status] a");
it("renders the matching link in-app, never asks while polling, clears on account change", async () => {
  discovery.mockResolvedValueOnce({ subscribed: true, story }).mockResolvedValue(null);
  act(() => root.render(createElement(ArticleAlerts)));
  await tick(3500);
  expect(discovery).toHaveBeenCalledWith({ action: "next", lang: "en" });
  expect(banner()?.href).toBe(story.href);
  expect(permission).not.toHaveBeenCalled();
  await act(async () => {
    change();
  });
  expect(banner()).toBeNull();
});
it("drops replies from an old account and links from the wrong origin or edition", async () => {
  let done!: (value: unknown) => void;
  discovery
    .mockReturnValueOnce(
      new Promise((r) => {
        done = r;
      }),
    )
    .mockResolvedValueOnce({ subscribed: true, story: { ...story, href: "https://other.test/en/news/a/" } })
    .mockResolvedValueOnce({ subscribed: true, story: { ...story, href: "https://news.startupbot.ai/vi/news/a/" } });
  act(() => root.render(createElement(ArticleAlerts)));
  await tick(3500);
  await act(async () => {
    change();
    done({ subscribed: true, story });
  });
  expect(banner()).toBeNull();
  await tick(60000);
  expect(discovery).toHaveBeenCalledTimes(3);
  expect(banner()).toBeNull();
});

it("presents only reviewed hints to an AI Twin owner and never silently edits their draft", async () => {
  const { TwinSuggestions } = await import("./TwinSuggestions");
  discovery.mockResolvedValueOnce({
    ids: ["margin", "margin", "evil.id"],
    style: "Never use this",
    text: "Never use this",
  });
  const onChange = vi.fn();
  const render = (value: string, limit = 2000) =>
    act(() => root.render(createElement(TwinSuggestions, { value, limit, onChange, disabled: false })));
  render("Keep this");
  expect(discovery).not.toHaveBeenCalled();
  await act(async () => {
    host.querySelector("button")!.click();
  });
  expect(discovery).toHaveBeenCalledWith({ action: "ideas" });
  expect(host.textContent).not.toContain("Never use this");
  expect(host.querySelectorAll("button")).toHaveLength(2);
  expect(onChange).not.toHaveBeenCalled();
  act(() => host.querySelectorAll("button")[1].click());
  expect(onChange).toHaveBeenCalledTimes(1);
  const draft = onChange.mock.calls[0][0];
  expect(draft).toMatch(/^Keep this\nWhen I ask about sales/);
  render(draft);
  expect(host.querySelectorAll("button")[1].disabled).toBe(true);
  render("Keep this", 9);
  expect(host.querySelectorAll("button")[1].disabled).toBe(true);
  act(() => change());
  expect(host.querySelectorAll("button")).toHaveLength(1);
});

it("renders translated preferences and topic names when the locale changes", async () => {
  choices();
  expect(host.textContent).toContain("Back to stories");
  await act(async () => {
    await loadLocale("vi");
  });
  choices();
  expect(host.textContent).toContain("Quay lại bài viết");
  expect(host.textContent).toContain("Theo dõi");
  expect(host.textContent).toContain("Mua sắm và săn ưu đãi");
  expect(host.textContent).not.toContain("personalUpdates.");
  await act(async () => {
    await loadLocale("en");
  });
});

it.each(["en", "vi"] as const)("keeps all %s Twin draft tips in sync with the mobile guidance", async (lang) => {
  await loadLocale(lang);
  for (const prompt of prompts) {
    const hint = twinHint(prompt.id);
    expect(hint).toContain(prompt[lang]);
    expect(hint).not.toMatch(/personalUpdates\.|\{(?:subject|tip)\}/);
  }
  expect(twinHint("unregistered tip")).toBeUndefined();
});

it("blocks background polls while off the grid and ignores responses from before a privacy change", async () => {
  const privacy = (offTheGrid: boolean) =>
    act(() => serverPrivacyArrived({ offTheGrid, usageData: false, dailyCheckin: false }));
  privacy(true);
  let done!: (result: unknown) => void;
  discovery
    .mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    )
    .mockResolvedValue({ subscribed: true, story });
  act(() => root.render(createElement(ArticleAlerts)));
  await tick(180000);
  act(() => {
    change();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("startupbot:updates-changed"));
  });
  expect(discovery).not.toHaveBeenCalled();
  privacy(false);
  expect(discovery).toHaveBeenCalledTimes(1);
  privacy(true);
  await act(async () => {
    done({ subscribed: true, story });
  });
  await tick(180000);
  expect(banner()).toBeNull();
  expect(discovery).toHaveBeenCalledTimes(1);
  privacy(false);
  await tick(1);
  expect(banner()?.href).toBe(story.href);
  privacy(true);
  expect(banner()).toBeNull();
  await tick(180000);
  expect(discovery).toHaveBeenCalledTimes(2);
});

it("waits for the privacy configuration before allowing account activity", async () => {
  vi.resetModules();
  const privacy = await import("@/lib/usage-data");
  expect(privacy.accountActivityAllowed()).toBe(false);
  privacy.serverPrivacyArrived({ offTheGrid: true, usageData: false, dailyCheckin: false });
  expect(privacy.accountActivityAllowed()).toBe(false);
  privacy.serverPrivacyArrived({ offTheGrid: false, usageData: false, dailyCheckin: false });
  expect(privacy.accountActivityAllowed()).toBe(true);
});

it("shows the same localized shopping tip in What’s new and the Brazilian Portuguese Twin draft", async () => {
  await loadLocale("pt-br");
  const guidance = questionGuidance("sale");
  expect(guidance?.tip).toContain("Confira o preço habitual");
  expect(twinHint("sale")).toContain(guidance?.tip);
  expect(twinHint("sale")).toContain("compras e ofertas");
  expect(questionGuidance("evil.id")).toBeUndefined();
});

it("follows the UI edition and rejects stale, duplicate or foreign shortcuts on mixed and legacy feeds", async () => {
  const { copyFor, editionName, headlinesFor } = await import("@/lib/browser-whats-new");
  const { default: languages } = await import("../../shared/localization/registry.json");
  for (const entry of languages) {
    expect(copyFor(entry.tag)).toBe(entry.id);
    expect(editionName(copyFor(entry.tag))).toBe(entry.native);
  }
  expect(["fr_FR", "vi-VN", "zh-Hant-HK", "pt-PT", "en-GB"].map(copyFor)).toEqual(["fr", "vi", "zh-tw", "pt-br", "en"]);
  const pin = { title: "Mới", href: "https://blog.startupbot.ai/vi/blog/moi/", pinned: true };
  const news = { title: "Tin", href: "https://news.startupbot.ai/vi/news/tin/" };
  expect(
    headlinesFor({ stories: [story, pin, pin, { ...news, pinned: true }, { ...pin, title: "Khác" }] }, "vi"),
  ).toEqual([pin, { ...news, pinned: false }]);
  expect(headlinesFor({ news: [story, news], blog: [pin] }, "vi").map((x) => x.href)).toEqual([pin.href, news.href]);
});

it("keeps a failed profile read separate from a signed-out feed", async () => {
  const { getBulletin } = await import("@/lib/browser-whats-new");
  const read = () => getBulletin("vi", "auto", new AbortController().signal);
  discovery.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce({}).mockResolvedValueOnce(null);
  await expect(read()).rejects.toThrow("offline");
  await expect(read()).rejects.toThrow("Invalid updates response");
  await expect(read()).resolves.toMatchObject({ signIn: true, stories: [] });
});

it("uses the relay client for an anonymous browser edition only after a signed-out response", async () => {
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  const client = await import("@/lib/relay-server");
  const request = vi
    .spyOn(client, "serverFetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 428 }))
    .mockResolvedValueOnce(Response.json({ stories: [story] }));
  const { getBulletin } = await import("@/lib/browser-whats-new");
  const signal = new AbortController().signal;
  await expect(getBulletin("en", "world", signal)).rejects.toThrow("Refresh updates");
  expect(request).toHaveBeenCalledTimes(1);
  await expect(getBulletin("en", "world", signal)).resolves.toMatchObject({ stories: [story] });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith("/api/web/whats-new?lang=en&region=world", {
    signal,
    credentials: "omit",
    redirect: "error",
  });
});

it("rechecks the account and bypasses the guest cache when the reader requests fresh headlines", async () => {
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  const client = await import("@/lib/relay-server");
  const make = (day: number) => Response.json({ stories: Array.from({ length: 5 }, (_, i) => ({
    title: `News ${day} item ${i}`, href: `https://news.startupbot.ai/en/news/day-${day}-item-${i}/`,
  })) });
  const signedOut = () => new Response(null, { status: 428 });
  const request = vi.spyOn(client, "serverFetch")
    .mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(make(1))
    .mockResolvedValueOnce(signedOut())
    .mockResolvedValueOnce(signedOut()).mockResolvedValueOnce(make(2))
    .mockResolvedValueOnce(signedOut());
  const { getBulletin } = await import("@/lib/browser-whats-new");
  const read = async (refresh = false) => (await getBulletin("en", "US", new AbortController().signal, refresh)).stories[0].title;
  expect(await read()).toBe("News 1 item 0");
  expect(await read()).toBe("News 1 item 0");
  expect(await read(true)).toBe("News 2 item 0");
  expect(await read()).toBe("News 2 item 0");
  expect(request).toHaveBeenCalledTimes(6);
});
