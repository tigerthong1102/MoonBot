// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AiMetricsRow } from "./PrivacyRows";

const state = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/privacy-switches", () => ({ useUsageDataOn: () => state.on }));
vi.mock("@/lib/use-owner-or-admin", () => ({}));
vi.mock("@/state/store-select", () => ({}));
vi.mock("@/lib/i18n", () => ({ t: (key: string) => key }));

afterEach(() => {
  vi.unstubAllGlobals();
  state.on = false;
});

it("shows the additional choice only after general consent on a local desktop and handles failed saves", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const save = vi.fn(async (value: boolean) => value);
  vi.stubGlobal("ogb", { desktopAnalytics: { aiMetrics: () => false, setAiMetrics: save } });
  const box = document.createElement("div");
  const root = createRoot(box);
  const render = () => act(async () => root.render(createElement(AiMetricsRow)));
  try {
    await render();
    expect(box.childElementCount).toBe(0);
    state.on = true;
    await render();
    const button = box.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(button.getAttribute("aria-checked")).toBe("false");
    await act(async () => button.click());
    expect(save).toHaveBeenCalledWith(true);
    expect(button.getAttribute("aria-checked")).toBe("true");
    save.mockRejectedValueOnce(new Error("storage unavailable"));
    await act(async () => button.click());
    expect(box.querySelector('[role="alert"]')).toBeTruthy();
    state.on = false;
    await render();
    expect(box.childElementCount).toBe(0);
  } finally {
    await act(async () => root.unmount());
  }
});
