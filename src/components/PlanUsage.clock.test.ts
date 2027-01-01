// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/state/store";
import { busiestWeekly, monthlySpend, PlanUsage } from "./PlanUsage";

vi.mock("@/state/store", () => ({ api: vi.fn() }));

const origin = Date.UTC(2026, 10, 17, 12);
const stamp = (ms: number) => new Date(origin + ms).toISOString();
const usage = (resetsAt: string | null) => ({ available: true, usedPercent: 75, remainingPercent: 25, resetsAt });
const report = (reset: string | null) => ({
  providers: [{
    id: "demo", name: "Demo", driver: "codex", ok: true, plan: null, error: null,
    weekly: usage(reset), fiveHour: { ...usage(stamp(1)), available: false },
    extra: [{ label: "Extra", ...usage("invalid") }],
    models: [{ name: "Fixture", windows: [{ label: "Weekly", ...usage(reset) }] }],
  }],
});
async function mount(deadline: string | null) {
  vi.useFakeTimers({ now: origin });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.mocked(api).mockResolvedValue(report(deadline));
  const element = document.createElement("div");
  const root = createRoot(element);
  await act(async () => { root.render(createElement(PlanUsage)); });
  return { element, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("ticks on second boundaries in the final minute and refreshes a shared deadline just once", async () => {
  const view = await mount(stamp(2_500));
  try {
    expect(view.element.textContent).toContain("3 sec");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(view.element.textContent).toContain("2 sec");
    await act(() => vi.advanceTimersByTimeAsync(1_999));
    expect(api).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api).toHaveBeenLastCalledWith("/api/plan-usage?refresh=1");
    expect(view.element.querySelector('[role="meter"]')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(api).toHaveBeenCalledTimes(2);
  } finally { view.unmount(); }
});

it("hides expired account and model readings through a failed refresh and restores only new readings", async () => {
  const view = await mount(stamp(1_000));
  try {
    expect(view.element.querySelectorAll('[role="meter"]')).toHaveLength(2);
    let reject!: (error: Error) => void;
    vi.mocked(api).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(view.element.querySelector('[role="meter"]')).toBeNull();
    expect(view.element.textContent).not.toContain("%");
    await act(async () => reject(new Error("offline")));
    expect(view.element.querySelector('[role="alert"]')?.textContent).toContain("offline");
    expect(view.element.textContent).toContain("quota unavailable");
    expect(view.element.textContent).not.toContain("%");
    expect(api).toHaveBeenCalledTimes(2);
    const fresh = report(stamp(120_000));
    fresh.providers[0]!.weekly = { ...usage(stamp(120_000)), remainingPercent: 62, usedPercent: 38 };
    vi.mocked(api).mockResolvedValueOnce(fresh);
    await act(async () => { view.element.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click(); });
    expect(view.element.textContent).toContain("62% left");
    expect(view.element.querySelector('[role="alert"]')).toBeNull();
    expect(api).toHaveBeenCalledTimes(3);
  } finally { view.unmount(); }
});

it("excludes expired weekly and monthly readings from the summary without hiding a valid provider", () => {
  const expired = report(stamp(0)).providers[0]!;
  const valid = report(stamp(1)).providers[0]!;
  expect(busiestWeekly({ providers: [expired, valid] }, origin)?.provider).toBe(valid);
  const monthly = { providers: [{ ...expired, weekly: expired.fiveHour, extra: [{ label: "Monthly spend", ...usage(stamp(0)) }] }] };
  expect(monthlySpend(monthly, origin - 1)).not.toBeNull();
  expect(monthlySpend(monthly, origin)).toBeNull();
});

it("cancels hidden timers and catches up on becoming visible", async () => {
  const view = await mount(stamp(61_000));
  try {
    expect(vi.getTimerCount()).toBe(1);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(vi.getTimerCount()).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(65_000));
    expect(api).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(api).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally { view.unmount(); }
});

it("does not poll a report with only unavailable or invalid deadlines", async () => {
  const view = await mount(null);
  try {
    expect(vi.getTimerCount()).toBe(0);
    expect(api).toHaveBeenCalledTimes(1);
  } finally { view.unmount(); }
});
