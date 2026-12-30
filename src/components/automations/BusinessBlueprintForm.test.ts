// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { businessOffers } from "@/lib/business-offers";
import { forgetConnectedApps, preloadConnectedApps } from "@/lib/connected-apps";
import type { Bot } from "@/state/store";
import { BusinessBlueprintForm } from "./BusinessBlueprintForm";
import { BusinessOffers } from "./BusinessOffers";

const api = vi.hoisted(() => vi.fn());
const routines: never[] = [];
vi.mock("@/state/store", () => ({ api }));
vi.mock("@/state/store-select", () => ({
  useStoreDispatch: () => vi.fn(), sameFields: vi.fn(),
  useStoreSelector: () => ({ config: {}, routines, routinesLoadState: "ready", instances: [{ instanceId: "engine", driverKind: "claudeAgent" }] }),
}));
vi.mock("@/lib/sha256", () => ({ sha256Hex: async (input: Uint8Array) => createHash("sha256").update(input).digest("hex") }));
vi.mock("@/lib/session", () => ({ readSessionState: () => Promise.resolve({ kind: "loopback" }) }));
vi.mock("@/lib/admin-scope", () => ({ unlessRefused: (_path: string, read: () => unknown) => read() }));
vi.mock("@/lib/connected-apps-cache", () => ({ readCachedInventory: () => null, writeCachedInventory: vi.fn(), clearCachedInventory: vi.fn() }));
vi.mock("@/lib/browser-records", () => ({ browserRecord: async () => undefined }));
vi.mock("@/state/team-people", () => ({ useTeamPeople: () => null }));
vi.mock("../TeamPrivateChatsLine", () => ({}));
vi.mock("../Select", () => ({ Select: (props: ComponentProps<"select">) => createElement("select", props) }));
vi.mock("../routines/CronScheduleFields", () => ({ CronSchedulePreview: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
const account = (id: string) => ({ services: { gmail: { connected: !!id, accounts: [{ id, status: "ACTIVE" }] } } });
const bot = { id: "reports", modelSelection: { instanceId: "engine" },
  tasks: ["A", "B"].map(threadId => ({ threadId, title: threadId })) } as Bot;

it("hides reports when this bot loses app access and prevents saving an already selected offer", async () => {
  forgetConnectedApps();
  api.mockReset().mockResolvedValue(account("original"));
  const host = document.createElement("div");
  const root = createRoot(host);
  const choose = vi.fn();
  const disabled = { ...bot, composio: false };
  const render = (current: Bot) => act(async () => { root.render(createElement(BusinessOffers, { bot: current, choose })); });
  try {
    await render(disabled);
    expect(api).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
    await render(bot);
    const suggestion = host.querySelector("button")!;
    expect(suggestion.textContent).toContain("Gmail");
    act(() => suggestion.click());
    await render(disabled);
    expect(host.textContent).toBe("");
    const props = { offer: choose.mock.calls[0]![0], onBack: vi.fn(), onClose: vi.fn() };
    await act(async () => { root.render(createElement(BusinessBlueprintForm, { ...props, bot })); });
    expect(host.querySelector("button[type=submit]")?.hasAttribute("disabled")).toBe(false);
    await act(async () => { root.render(createElement(BusinessBlueprintForm, { ...props, bot: disabled })); });
    expect(host.querySelector("button[type=submit]")?.hasAttribute("disabled")).toBe(true);
    api.mockClear();
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(api).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); forgetConnectedApps(); }
});

it.each(["original", "replacement", ""])("freezes the selected chat and checks a new inventory even with a pending read (%s)", async id => {
  forgetConnectedApps();
  const slow = deferred<ReturnType<typeof account>>(), fresh = deferred<ReturnType<typeof account>>();
  const saved = deferred<{ routine: object }>();
  api.mockReset().mockReturnValueOnce(slow.promise).mockReturnValueOnce(fresh.promise).mockReturnValueOnce(saved.promise);
  const pending = preloadConnectedApps();
  const [offer] = await businessOffers({ ...account("original"), authoritative: true }, "local", bot.id, undefined, []);
  expect(offer).toBeDefined();
  const host = document.createElement("div");
  const root = createRoot(host);
  const close = vi.fn();
  try {
    await act(async () => { root.render(createElement(BusinessBlueprintForm, { bot, offer, onBack: vi.fn(), onClose: close })); });
    const recipient = host.querySelector("option[value=A]")!.closest("select")!;
    function select(value: string) {
      recipient.value = value;
      recipient.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const submit = () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    act(() => { select("A"); });
    expect(recipient.value).toBe("A");
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => { submit(); select("B"); });
    expect(recipient.disabled).toBe(true);
    expect(recipient.value).toBe("A");
    const status = host.querySelector('[role="status"][aria-live="polite"]')!;
    expect(status.textContent).toBe(t("common.saving"));
    await act(async () => { submit(); });
    expect(api).toHaveBeenCalledTimes(2);
    expect(api.mock.calls[1]?.[1].headers).toEqual({ "cache-control": "no-cache" });
    await act(async () => { slow.resolve(account("original")); await pending; });
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => { fresh.resolve(account(id)); });
    if (id === "original") {
      expect(api).toHaveBeenCalledTimes(3);
      expect(JSON.parse(api.mock.calls[2]![1].body)).toMatchObject({ resultsThreadId: "A", enabled: false });
      expect(recipient.disabled).toBe(true);
      expect(status.textContent).toBe(t("common.saving"));
      await act(async () => { submit(); });
      expect(api).toHaveBeenCalledTimes(3);
      await act(async () => { saved.resolve({ routine: {} }); });
      expect(status.textContent).toBe("");
      expect(close).toHaveBeenCalledTimes(1);
    } else {
      expect(host.querySelector('[role="alert"]')).toBeTruthy();
      expect(api).toHaveBeenCalledTimes(2);
      expect(recipient.disabled).toBe(false);
      expect(status.textContent).toBe("");
      expect(close).not.toHaveBeenCalled();
    }
  } finally { act(() => root.unmount()); forgetConnectedApps(); }
});

it("keeps browser demo offline and submits a real offer only to the account-scoped endpoint", async () => {
  api.mockReset();
  const host = document.createElement("div");
  const root = createRoot(host);
  const close = vi.fn();
  const props = { hosted: true, bot, onBack: vi.fn(), onClose: close };
  const submit = () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); };
  try {
    await act(async () => { root.render(createElement(BusinessBlueprintForm, props)); });
    expect(host.querySelector("button[type=submit]")).toBeNull();
    await act(async () => { submit(); });
    expect(api).not.toHaveBeenCalled();
    const offer = { key: "business-offer:test", source: "Gmail", template: "invoices" } as const;
    api.mockResolvedValueOnce({ routine: { enabled: false } });
    await act(async () => { root.render(createElement(BusinessBlueprintForm, { ...props, key: "real", offer })); });
    await act(async () => { submit(); submit(); });
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]![0]).toBe("/api/connectors/reports");
    expect(JSON.parse(api.mock.calls[0]![1].body)).toMatchObject({
      businessOfferKey: offer.key, businessReport: { template: "invoices", days: 7 }, enabled: false,
      resultsThreadId: null, access: "read-gmail",
    });
    expect(close).toHaveBeenCalledTimes(1);
  } finally { act(() => root.unmount()); }
});

it("clears the saving announcement after a rejected save and lets the owner retry once", async () => {
  const pending = deferred<{ routine: object }>();
  api.mockReset().mockReturnValueOnce(pending.promise.then(() => { throw new Error("Unavailable"); }))
    .mockResolvedValueOnce({ routine: {} });
  const host = document.createElement("div"), root = createRoot(host);
  const close = vi.fn(), submit = () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  try {
    await act(async () => { root.render(createElement(BusinessBlueprintForm, { bot, onBack: vi.fn(), onClose: close })); });
    const status = host.querySelector('[role="status"]')!, button = host.querySelector<HTMLButtonElement>('[type="submit"]')!;
    expect(status.textContent).toBe("");
    await act(async () => { submit(); submit(); });
    expect(status.textContent).toBe(t("common.saving"));
    expect(button.disabled).toBe(true);
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve({ routine: {} }); });
    expect(status.textContent).toBe("");
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(button.disabled).toBe(false);
    expect(close).not.toHaveBeenCalled();
    await act(async () => { submit(); submit(); });
    expect(api).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { act(() => root.unmount()); }
});
