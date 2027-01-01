// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { type ChatActivity, ChatActivityControls, useChatActivity } from "./ChatActivity";

const dispatch = vi.hoisted(() => vi.fn());
vi.mock("@/state/store-select", () => ({ useStoreDispatch: () => dispatch }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps chat activity stable across parent renders and preserves the other switch when toggled", async () => {
  const routinesKey = "omb-advanced-chat-automation";
  const toolsKey = "omb-advanced-chat-tools";
  localStorage.setItem(routinesKey, "hide");
  localStorage.removeItem(toolsKey);
  const root = createRoot(document.createElement("div"));
  let activity!: ChatActivity;
  function Probe() {
    const current = useChatActivity();
    useLayoutEffect(() => { activity = current; });
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    const initial = activity;
    expect(initial).toMatchObject({ routines: false, tools: true });
    await act(async () => root.render(createElement(Probe)));
    expect(activity).toBe(initial);

    await act(async () => activity.toggleRoutines());
    expect(activity).toMatchObject({ routines: true, tools: true });
    expect(activity.toggleTools).toBe(initial.toggleTools);
    expect(localStorage.getItem(routinesKey)).toBe("show");
    const afterRoutines = activity;

    await act(async () => activity.toggleTools());
    expect(activity).toMatchObject({ routines: true, tools: false });
    expect(activity.toggleRoutines).toBe(afterRoutines.toggleRoutines);
    expect(localStorage.getItem(toolsKey)).toBe("hide");
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(routinesKey);
    localStorage.removeItem(toolsKey);
  }
});

it.each([false, true])("dismisses chat activity on Escape, outside press and opening logs (compact=%s)", async (compact) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const activity = { tools: true, routines: true, toggleTools: vi.fn(), toggleRoutines: vi.fn() };
  try {
    await act(async () => root.render(createElement(ChatActivityControls, { activity, botId: "ken", compact })));
    const trigger = host.querySelector<HTMLButtonElement>("[data-chat-activity]")!;
    const open = async () => {
      await act(async () => trigger.click());
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    };
    const panel = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    expect(panel.hidden).toBe(true);
    await open();
    expect(panel.hidden).toBe(false);
    const toggle = panel.querySelector<HTMLElement>('[role="switch"]')!;
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    await act(async () => { toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(trigger);
    expect(panel.hidden).toBe(true);
    await open();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await open();
    await act(async () => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await open();
    await act(async () => host.querySelector<HTMLButtonElement>("section section > button")!.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "showRoutines", section: "logs", botId: "ken" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    dispatch.mockClear();
  }
});
