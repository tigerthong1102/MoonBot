// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { initialState, type AppState, type Bot } from "./store";
import { ownerMayReadAheadHere, threadPrefetch, usePrefetchedSwitch, useReadAhead } from "./use-thread-prefetch";

it("shows the prefetched thread idle and checks current ownership on each read", () => {
  const bot: Bot = {
    id: "b", name: "B", title: "", description: "", color: "green", unread: false,
    notifications: true, modelSelection: { instanceId: "fake", model: "test" },
    threadId: "old", switchingTo: "new", messages: [], busy: true,
    turnStartedAt: 42, waitingForTeammates: true, pinnedMessageId: "old-pin",
  };
  let state: AppState = { ...initialState, hydrated: true, bots: [bot] };
  const page = { messages: [], hasMore: true, activeLeafId: "new-leaf" };
  const peek = vi.spyOn(threadPrefetch, "peek").mockImplementation(id => id === "new" ? page : undefined);
  const root = createRoot(document.createElement("div"));
  let shown: Bot | undefined;
  function Probe() {
    useReadAhead(() => state);
    shown = usePrefetchedSwitch(bot);
    return null;
  }
  try {
    flushSync(() => root.render(createElement(Probe)));
    expect(shown).toMatchObject({
      threadId: "new", busy: false, activity: undefined, turnStartedAt: null,
      waitingForTeammates: false, pinnedMessageId: undefined, activeLeafId: "new-leaf", hasMore: true,
    });
    expect(shown?.messages).toBe(page.messages);
    expect(ownerMayReadAheadHere("b")).toBe(true);
    state = { ...state, bots: [] };
    expect(ownerMayReadAheadHere("b")).toBe(false);
  } finally {
    flushSync(() => root.unmount());
    peek.mockRestore();
  }
});
