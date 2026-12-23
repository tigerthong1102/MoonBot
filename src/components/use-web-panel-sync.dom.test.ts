// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ForkPanelState } from "@/state/fork-panel";
import { threadPagesNewestFirst } from "@/state/message-history";
import { useWebPanelSync } from "./use-web-panel-sync";

vi.mock("@/state/message-history", () => ({ threadPagesNewestFirst: vi.fn() }));

it("keeps the open page on a network error and refreshes on the next snapshot", async () => {
  const panel: ForkPanelState = {
    kind: "bot", ownerId: "bot", threadId: "fork", loadId: "load", loading: false, loadFailed: false,
    messages: [{ id: "first", role: "user", kind: "text", text: "Hello", at: 1, parentId: null }],
    activeLeafId: "first",
  };
  const dispatch = vi.fn();
  const page = { messages: panel.messages, activeLeafId: "first", hasMore: false };
  const pages = vi.mocked(threadPagesNewestFirst)
    .mockImplementationOnce(async function* () { yield Promise.reject(new Error("offline")); })
    .mockImplementationOnce(async function* () { yield page; });
  function Panel({ snapshot }: { snapshot: number }) {
    useWebPanelSync(panel, snapshot, dispatch);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  try {
    await act(async () => root.render(createElement(Panel, { snapshot: 1 })));
    expect(pages).toHaveBeenCalledWith("fork");
    expect(dispatch).not.toHaveBeenCalled();
    expect(panel.messages.map(message => message.id)).toEqual(["first"]);
    await act(async () => root.render(createElement(Panel, { snapshot: 2 })));
    expect(pages).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      type: "forkPanelRefresh", threadId: "fork", loadId: "load", held: new Set(["first"]), page,
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllEnvs();
    pages.mockReset();
  }
});
