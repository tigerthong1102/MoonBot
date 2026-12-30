// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, type Bot } from "@/state/store";

vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({}) }));
// Thread trees are an Advanced surface: Simple mode lists bots only.
vi.mock("@/lib/interface-mode", async (original) => ({ ...await original<typeof import("@/lib/interface-mode")>(), useAdvancedMode: () => true }));
vi.mock("@/lib/thread-preferences", async (original) => ({ ...await original<typeof import("@/lib/thread-preferences")>(),
  useShowThreads: () => true, useThreadsChosenOn: () => false,
}));
import { BotListItem, botRowProps } from "./Sidebar";
import { forgetSearchDisclosuresForTests } from "@/lib/search-disclosure";

const bot: Bot = {
  id: "atlas", threadId: "current", name: "Atlas", title: "", description: "",
  notifications: true, color: "green", unread: false, modelSelection: { instanceId: "claude", model: "test" },
  messages: [{ id: "reply", role: "bot", kind: "text", text: "The latest reply", at: 1 }],
  tasks: [{ threadId: "current", title: "Current", createdAt: 1 }],
};
let host: HTMLDivElement, root: Root;
async function render(candidate = bot, query = "", revealThread: typeof initialState.revealThread = null) {
  const state = { ...initialState, activeView: "chat" as const, selectedId: bot.id, revealThread };
  const props = botRowProps(state, vi.fn(), candidate, { query, density: "comfortable", onMenu: vi.fn() });
  await act(async () => root.render(createElement(BotListItem, props)));
  return host.innerHTML;
}
const ownerTag = (markup: string) => markup.match(/<div[^>]*data-sidebar-bot-row="atlas"[^>]*>/)?.[0];
function expectSoleRow(markup: string) {
  expect(ownerTag(markup)).toContain('aria-current="page"');
  expect(markup).not.toContain('data-sidebar-thread-row=');
  expect(markup).not.toContain("Collapse Atlas threads");
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ messages: [] })));
  forgetSearchDisclosuresForTests();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("bot row expansion follows the visible thread tree", () => {
  it("restores the sole conversation preview after clearing a thread search", async () => {
    expect(await render(bot, "Current")).toContain('data-sidebar-thread-row="current"');
    const markup = await render();
    expectSoleRow(markup);
    expect(markup).toContain("The latest reply");
  });

  it("puts a list back the way it was when the search that opened it is cleared (MOCA-293)", async () => {
    const multiple = { ...bot, tasks: [...bot.tasks!, { threadId: "older", title: "Earlier", createdAt: 0 }] };
    expect(await render(multiple, "Current")).toContain('data-sidebar-thread-row="current"');
    const cleared = await render(multiple);
    expect(cleared).not.toContain('data-sidebar-thread-row=');
    expect(cleared).toContain("Expand Atlas threads");
  });

  it("does not open a bot that matches a search only by name", async () => {
    const multiple = { ...bot, tasks: [...bot.tasks!, { threadId: "older", title: "Earlier", createdAt: 0 }] };
    const markup = await render(multiple, "Atlas");
    expect(markup).not.toContain('data-sidebar-thread-row=');
    expect(markup).toContain("Expand Atlas threads");
  });

  it("restores the owner row when an expanded list loses its second thread", async () => {
    const multiple = { ...bot, tasks: [...bot.tasks!, { threadId: "older", title: "Earlier", createdAt: 0 }] };
    await render(multiple, "", { threadId: "older", nonce: 1 });
    const expanded = await render(multiple);
    expect(expanded).toContain('data-sidebar-thread-row="older"');
    expect(ownerTag(expanded)).not.toContain('aria-current="page"');
    const sole = await render();
    expectSoleRow(sole);
    expect(sole).toContain("The latest reply");
  });

  it.each([
    [{ busy: true }, '<span dir="auto" data-sidebar-working-phrase="" class="truncate">Thinking</span>'],
    [{ activity: "waiting-on-you" }, '<span dir="auto" class="min-w-0 overflow-hidden whitespace-nowrap">Waiting for you…'],
    [{ waitingForTeammates: true }, '<span dir="auto" class="min-w-0 overflow-hidden whitespace-nowrap">Waiting on a teammate…'],
  ] as const)("keeps sole-thread activity visible after a reveal (%j)", async (status, label) => {
    const reveal = { threadId: "current", nonce: 1 };
    await render({ ...bot, ...status }, "", reveal);
    const markup = await render({ ...bot, ...status }, "", reveal);
    expectSoleRow(markup);
    expect(markup).toContain(label);
  });
});
