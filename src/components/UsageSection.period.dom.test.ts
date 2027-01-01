// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "@/state/store";
import { SettingsLook } from "./SettingsPrimitives";
import { UsageSection } from "./UsageSection";

vi.mock("@/state/store", () => ({ api: vi.fn() }));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: (select: (state: { bots: never[] }) => unknown) => select({ bots: [] }),
  sameFields: Object.is,
}));
vi.mock("@/lib/live-events", () => ({ listenLiveFrames: () => () => {} }));
vi.mock("./PlanUsage", () => ({ PlanUsage: () => null }));
vi.mock("./UsageBudget", () => ({ UsageBudgetCards: () => null }));
vi.mock("./usage/UsageInsights", () => ({ UsageInsightsPanel: () => null }));
vi.mock("./usage/TraceView", () => ({ TraceView: ({ id }: { id: string }) => "Open trace " + id }));
vi.mock("./usage/TraceWaterfall", () => ({ LiveBadge: () => null }));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));

it("keeps a retryable page after an outage and removes both the list and open trace on lost access", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const run = (id: string) => ({ id, title: id, bots: [], timed: true, durationMs: 100, startedAt: 1, errors: 0, costUsd: null });
  let denied = false;
  let page = 0;
  let rejectOld!: (cause: Error) => void;
  const refusal = (status: number) => Object.assign(new Error("Access denied"), { status });
  vi.mocked(api).mockImplementation(async url => {
    if (!String(url).startsWith("/api/usage/traces")) return { groupBy: "bot", groups: [] };
    if (denied) throw refusal(403);
    if (!String(url).includes("offset=1&")) return { roots: [run("First")], next: 1 };
    page++;
    if (page === 1) throw Object.assign(new Error("Offline"), { status: 503 });
    if (page === 2) return new Promise((_resolve, reject) => { rejectOld = reject; });
    if (page === 3) throw refusal(401);
    return { roots: [run("Second")] };
  });
  const more = () => Array.from(node.querySelectorAll("button")).find(button => button.textContent === "Show more")!;
  const refresh = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  try {
    await act(async () => root.render(createElement(SettingsLook.Provider, { value: true }, createElement(UsageSection))));
    await act(async () => more().click());
    expect(node.querySelector('[role="alert"]')?.textContent).toContain("Offline");
    expect(node.textContent).toContain("First");
    await act(async () => more().click());
    expect(more().disabled).toBe(true);
    await refresh();
    await act(async () => rejectOld(refusal(403)));
    expect(node.querySelector('[role="alert"]')).toBeNull();
    expect(node.textContent).toContain("First");
    await act(async () => more().click());
    expect(node.querySelector('[data-testid="usage-run"]')).toBeNull();
    expect(node.querySelector('[role="alert"]')?.textContent).toContain("Access denied");
    await act(async () => node.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await act(async () => more().click());
    expect(node.querySelectorAll('[data-testid="usage-run"]')).toHaveLength(2);
    await act(async () => node.querySelector<HTMLButtonElement>('[data-testid="usage-run"]')!.click());
    expect(node.textContent).toContain("Open trace First");
    denied = true;
    await refresh();
    expect(node.querySelector('[role="alert"]')?.textContent).toContain("Access denied");
    expect(node.querySelector('[data-testid="usage-run"]')).toBeNull();
    expect(node.textContent).not.toContain("Open trace First");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps unsaved limits and hides the previous period while new usage is loading", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const caps = { stops: "unattended", server: {}, bots: {}, env: { stops: false, server: [] }, caps: [
    { id: "server:day:tokens", scope: "server", period: "day", unit: "tokens", limit: 500, used: 210, percent: 42, resetsAt: Date.now()+60_000 },
  ] };
  const group = { key: "bot:a", label: "Writer", input: 10, output: 4, cachedInput: 0, turns: 1, costUsd: null };
  const data = { groupBy: "bot", groups: [group], total: { unmeasuredTurns: 0 }, caps };
  let calls = 0;
  let finish!: (r: unknown) => void;
  let fail!: (reason: unknown) => void;
  vi.mocked(api).mockImplementation(async url => {
    if (String(url).startsWith("/api/usage/traces")) return { roots: [] };
    if (!calls++) return data;
    return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  });
  try {
    await act(async () => root.render(createElement(SettingsLook.Provider, { value: true }, createElement(UsageSection))));
    const field = node.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const limits = node.querySelector("[data-startupbot-limits]")!;
    expect(limits.textContent).toContain("StartupBot");
    expect(limits.textContent).toContain("290 / 500");
    expect(limits.compareDocumentPosition(node.querySelector('[data-testid="usage-controls"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(node.querySelector("[data-usage-bots]")?.textContent).toContain("14 tokens");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(field, "125");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const period = node.querySelector<HTMLSelectElement>('[data-testid="usage-controls"] select')!;
    await act(async () => {
      period.value = "today";
      period.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(node.querySelector("[data-usage-bots]")).toBeNull();
    expect(node.contains(field)).toBe(true);
    expect(node.querySelector("[data-startupbot-limits]")).toBeNull();
    await act(async () => finish({ ...data, groups: [{ ...group, input: 20 }] }));
    expect(field.value).toBe("125");
    expect(node.querySelector("[data-usage-bots]")?.textContent).toContain("24 tokens");
    const changePeriod = (value: string) => act(async () => {
      period.value = value;
      period.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await changePeriod("week");
    await act(async () => fail(Object.assign(new Error("Unavailable"), { status: 503 })));
    expect(node.querySelector("[data-usage-bots]")).toBeNull();
    expect(node.contains(field)).toBe(true);
    expect(field.closest("[hidden]")).not.toBeNull();
    expect(node.querySelector('[role="alert"]')).not.toBeNull();
    await changePeriod("days90");
    expect(node.querySelector('[role="alert"]')).toBeNull();
    expect(field.closest("[hidden]")).not.toBeNull();
    await act(async () => fail(new TypeError("Offline")));
    await act(async () => node.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(node.querySelector('[role="alert"]')).toBeNull();
    expect(field.closest("[hidden]")).not.toBeNull();
    await act(async () => finish(data));
    expect(node.querySelector("[data-usage-bots]")?.textContent).toContain("14 tokens");
    expect(node.contains(field)).toBe(true);
    expect(field.closest("[hidden]")).toBeNull();
    expect(field.value).toBe("125");
    await changePeriod("month");
    await act(async () => fail(Object.assign(new Error("Forbidden"), { status: 403 })));
    expect(node.contains(field)).toBe(false);
    expect(node.querySelector("[data-usage-bots]")).toBeNull();
    const urls = [...vi.mocked(api).mock.calls.map(([url]) => String(url)), node.querySelector<HTMLAnchorElement>("a[download]")!.href];
    expect(urls.every(url => new URL(url, "https://qa.invalid").searchParams.has("tz"))).toBe(true);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("refreshes workspace caps and the local day after rollover without clearing a draft", async () => {
  vi.useFakeTimers({ now: new Date(2026, 9, 12, 23, 59, 59, 500) });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const end = Date.now() + 500;
  let used = 210;
  const ranges: string[] = [];
  vi.mocked(api).mockImplementation(async url => {
    if (String(url).startsWith("/api/usage/traces")) return { roots: [] };
    ranges.push(String(url));
    return { groupBy: "bot", groups: [], total: { unmeasuredTurns: 0 },
      caps: { stops: "unattended", server: {}, bots: {}, env: { stops: false, server: [] }, caps: [
        { id: "daily", scope: "server", period: "day", unit: "tokens", limit: 500, used, percent: used / 5,
          resetsAt: used === 210 ? end : end + 86_400_000 },
      ] } };
  });
  try {
    await act(async () => root.render(createElement(SettingsLook.Provider, { value: true }, createElement(UsageSection))));
    const limits = () => node.querySelector("[data-startupbot-limits]")?.textContent;
    const field = node.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(limits()).toContain("290 / 500");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "125");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(api).mockClear();
    used = 0;
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(ranges.at(-1)).toContain("to=2026-10-13");
    expect(limits()).toContain("500 / 500");
    expect(vi.mocked(api).mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(vi.mocked(api).mock.calls.every(([,init]) => init?.background === true)).toBe(true);
    used = 30;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(limits()).toContain("470 / 500");
    expect(node.contains(field)).toBe(true);
    expect(field.value).toBe("125");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
