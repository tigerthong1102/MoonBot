// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getBulletin, type Bulletin } from "@/lib/browser-whats-new";
import { t } from "@/lib/i18n";
import { subjects, updateChoices } from "@/lib/discovery";
import { BrowserWhatsNew } from "./BrowserWhatsNew";

vi.mock("@/lib/discovery", async (original) => ({
  ...(await original<typeof import("@/lib/discovery")>()),
  updateChoices: vi.fn(async () => {}),
}));
vi.mock("@/lib/browser-whats-new", async (original) => ({
  ...(await original<typeof import("@/lib/browser-whats-new")>()),
  getBulletin: vi.fn(),
}));

const feed: Bulletin = {
  detected: null,
  stories: [{ title: "Local story", href: "#story" }],
  profile: {
    owner: "fixture", revision: "1",
    settings: { enabled: false, dismissed: false, alerts: false, follow: [], mute: [], learn: false, measure: false },
  },
};
let root: ReturnType<typeof createRoot>;
const button = (label: string) => Array.from(document.querySelectorAll("button"))
  .find((item) => item.getAttribute("aria-label") === label || item.textContent === label)!;
async function click(item: HTMLButtonElement) {
  await act(async () => { item.focus(); item.click(); });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getBulletin).mockResolvedValue(feed);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(BrowserWhatsNew)));
  const anchor = document.querySelector<HTMLButtonElement>("[data-whats-new]")!;
  vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(new DOMRect(210, 630, 40, 40));
  await click(anchor);
});
afterEach(() => {
  act(() => root.unmount());
  vi.mocked(getBulletin).mockReset();
  vi.mocked(updateChoices).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it.each(["save", "refresh"])("keeps keyboard focus through %s and returns it to the trigger", async (action) => {
  const pending = Promise.withResolvers<Bulletin>();
  vi.mocked(getBulletin).mockReturnValueOnce(pending.promise);
  if (action === "save") {
    await click(button(t("personalUpdates.chooseYourInterests")));
    await click(button(t("personalUpdates.saveAndSync")));
  } else {
    await click(button(t("organization.refresh")));
  }
  expect(document.querySelector("[data-whats-new-panel]")!.contains(document.activeElement)).toBe(true);
  await act(async () => pending.resolve(feed));
  expect(document.activeElement).toBe(button(t(action === "save" ? "personalUpdates.personalize" : "organization.refresh")));
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(document.activeElement).toBe(document.querySelector("[data-whats-new]"));
});

it("leaves focus on Close if the user has moved there while saving", async () => {
  const pending = Promise.withResolvers<void>();
  vi.mocked(updateChoices).mockReturnValueOnce(pending.promise);
  await click(button(t("personalUpdates.chooseYourInterests")));
  await click(button(t("personalUpdates.saveAndSync")));
  const close = button(t("common.close"));
  close.focus();
  await act(async () => pending.resolve());
  expect(document.activeElement).toBe(close);
});

it.each(["later", "reopen", "picker"])("preserves country selection during a delayed %s save", async (action) => {
  const pending = Promise.withResolvers<void>();
  vi.mocked(updateChoices).mockReturnValueOnce(pending.promise);
  if (action === "reopen") {
    await click(button(t("personalUpdates.chooseYourInterests")));
    await click(button(t("personalUpdates.saveAndSync")));
    await click(button(t("common.close")));
    await click(document.querySelector<HTMLButtonElement>("[data-whats-new]")!);
  } else {
    await click(button(t("personalUpdates.notNow")));
  }
  const picker = document.querySelector<HTMLButtonElement>("[data-market]")!;
  if (action !== "picker") await click(picker);
  const target = action === "picker" ? picker : document.querySelector<HTMLInputElement>('input[type="search"]')!;
  target.focus();
  await act(async () => pending.resolve());
  expect(document.activeElement).toBe(target);
});

it.each(["failure", "timeout"])("shows a save %s after reopening and lets the user try again", async outcome => {
  const pending = Promise.withResolvers<void>();
  const original = await vi.importActual<typeof import("@/lib/discovery")>("@/lib/discovery");
  vi.stubGlobal("ogb", { personalAccount: { discovery: () => pending.promise } });
  vi.mocked(updateChoices).mockImplementationOnce(original.updateChoices);
  vi.useFakeTimers();
  try {
    await click(button(t("personalUpdates.notNow")));
    await click(button(t("common.close")));
    await click(document.querySelector<HTMLButtonElement>("[data-whats-new]")!);
    if (outcome === "failure") await act(async () => pending.reject(new Error("offline")));
    else await act(async () => { await vi.advanceTimersByTimeAsync(15_001); });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(t("personalUpdates.couldNotSaveReviewYour"));
    expect(vi.mocked(getBulletin).mock.calls.length).toBeGreaterThan(1);
    await click(button(t("personalUpdates.notNow")));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(updateChoices).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    pending.resolve();
  }
});

it.each(["closed", "back", "reload"])("refreshes a late desktop save and preserves focus (%s)", async mode => {
  const pending = Promise.withResolvers<{ ok: true }>();
  const original = await vi.importActual<typeof import("@/lib/discovery")>("@/lib/discovery");
  vi.stubGlobal("ogb", { personalAccount: { discovery: () => pending.promise } });
  vi.mocked(updateChoices).mockImplementationOnce(original.updateChoices);
  const changed = vi.fn();
  window.addEventListener("startupbot:updates-changed", changed);
  vi.useFakeTimers();
  try {
    await click(button(t("personalUpdates.notNow")));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_001); });
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
    const reads = vi.mocked(getBulletin).mock.calls.length;
    const personalize = () => button(t("personalUpdates.personalize"));
    expect(document.activeElement).toBe(personalize());
    if (mode !== "closed") await click(personalize());
    const topic = () => document.querySelector<HTMLButtonElement>("fieldset button[aria-pressed]")!;
    if (mode === "reload") await click(topic());
    await act(async () => pending.resolve({ ok: true }));
    if (mode !== "closed") {
      expect(getBulletin).toHaveBeenCalledTimes(reads);
      if (mode === "reload") {
        const save = button(t("personalUpdates.saveAndEnableAlerts"));
        expect(save.closest("fieldset")?.disabled).toBe(true);
        await click(save);
        expect(updateChoices).toHaveBeenCalledTimes(1);
        expect(topic().getAttribute("aria-pressed")).toBe("true");
        await click(button(t("personalUpdates.refreshPreferences")));
      } else {
        await click(button(t("personalUpdates.backToStories")));
      }
    }
    expect(document.activeElement).toBe(personalize());
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.activeElement).toBe(document.querySelector("[data-whats-new]"));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(getBulletin).toHaveBeenCalledTimes(reads + 1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  } finally {
    vi.useRealTimers();
    window.removeEventListener("startupbot:updates-changed", changed);
  }
});

it("can open interests without a revision or a help receipt", async () => {
  const profile = { ...feed.profile! };
  Reflect.deleteProperty(profile, "revision");
  vi.mocked(getBulletin).mockResolvedValueOnce({ ...feed, profile });
  await click(button(t("common.close")));
  await click(document.querySelector<HTMLButtonElement>("[data-whats-new]")!);
  await click(button(t("personalUpdates.chooseYourInterests")));
  expect(document.querySelector("fieldset [aria-pressed]")).not.toBeNull();
  expect(updateChoices).not.toHaveBeenCalled();
});

it("reopens with the saved topic even when the panel reopened before the write finished", async () => {
  const pending = Promise.withResolvers<void>();
  vi.mocked(updateChoices).mockReturnValueOnce(pending.promise);
  const follow = () => document.querySelector<HTMLButtonElement>("fieldset button[aria-pressed]")!;
  await click(button(t("personalUpdates.chooseYourInterests")));
  await click(follow());
  expect(follow().getAttribute("aria-pressed")).toBe("true");
  vi.stubGlobal("Notification", { permission: "denied" });
  await click(button(t("personalUpdates.saveAndEnableAlerts")));
  expect(updateChoices).toHaveBeenCalledWith(feed.profile, "save", expect.objectContaining({ follow: [subjects[0]] }), expect.any(Function));
  await click(button(t("common.close")));
  await click(document.querySelector<HTMLButtonElement>("[data-whats-new]")!);
  vi.mocked(getBulletin).mockResolvedValue({ ...feed, profile: { ...feed.profile!, revision: "2",
    settings: { ...feed.profile!.settings, enabled: true, follow: [subjects[0]] } } });
  await act(async () => pending.resolve());
  await click(button(t("personalUpdates.personalize")));
  expect(follow().getAttribute("aria-pressed")).toBe("true");
});

it("does not wait for the previous account or accept its errors after a reset", async () => {
  const pending = Promise.withResolvers<void>();
  vi.mocked(updateChoices).mockReturnValueOnce(pending.promise);
  await click(button(t("personalUpdates.notNow")));
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  vi.mocked(getBulletin).mockResolvedValue({ ...feed, profile: { ...feed.profile!, owner: "second" } });
  await click(document.querySelector<HTMLButtonElement>("[data-whats-new]")!);
  await click(button(t("personalUpdates.personalize")));
  const follow = document.querySelector<HTMLButtonElement>("fieldset button[aria-pressed]")!;
  await click(follow);
  await act(async () => pending.reject(new Error("previous account")));
  expect(document.activeElement).toBe(follow);
  expect(follow.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("does not steal focus if the user moves on before the refresh completes", async () => {
  const pending = Promise.withResolvers<Bulletin>();
  vi.mocked(getBulletin).mockReturnValueOnce(pending.promise);
  await click(button(t("organization.refresh")));
  const region = document.querySelector<HTMLButtonElement>("[data-market]")!;
  region.focus();
  await act(async () => pending.resolve(feed));
  expect(document.activeElement).toBe(region);
});
