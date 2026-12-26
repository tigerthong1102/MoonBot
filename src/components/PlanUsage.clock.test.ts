// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/state/store";
import { PlanUsage } from "./PlanUsage";

vi.mock("@/state/store", () => ({ api: vi.fn() }));

const origin = Date.UTC(2026, 10, 17, 12);
const stamp = (ms: number) => new Date(origin + ms).toISOString();
const usage = (resetsAt: string | null) => ({ available: true, usedPercent: 75, remainingPercent: 25, resetsAt });
const report = (reset: string | null) => ({
  providers: [{
    id: "demo", name: "Demo", driver: "codex", ok: true,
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
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(api).toHaveBeenCalledTimes(2);
  } finally { view.unmount(); }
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
