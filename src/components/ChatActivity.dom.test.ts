// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { type ChatActivity, useChatActivity } from "./ChatActivity";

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
