import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ConfigStatus, Group } from "@/state/store";

vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});

const { StoreContext, StoreProvider, initialState } = await import("@/state/store");
const { ConversationTurnLimit } = await import("./ConversationTurnLimit");
const { RoomTurnTimeoutSettings } = await import("./RoomTurnTimeoutSettings");
afterAll(() => vi.unstubAllGlobals());

const room = (tasks: Group["tasks"]): Group => ({
  id: "room",
  threadId: "launch",
  name: "Launch",
  memberIds: [],
  defaultResponder: { kind: "mentions" },
  bulletin: "",
  unread: false,
  createdAt: 1,
  messages: [],
  tasks,
});

describe("conversation turn limit", () => {
  it.each([undefined, { turnTimeoutMinutes: 45 }])("renders the chat and its settings with rooms %j", (rooms) => {
    const config = { rooms } as ConfigStatus;
    const value = {
      state: { ...initialState, config }, dispatch: vi.fn(), flushBotPatches: vi.fn(),
      refreshInstances: vi.fn(), refreshModels: vi.fn(),
    };
    const markup = renderToStaticMarkup(createElement(
      StoreContext.Provider, { value },
      createElement(ConversationTurnLimit, { group: room([{ threadId: "launch", title: "Launch", createdAt: 1, turnTimeoutMinutes: 30 }]) }),
      createElement(RoomTurnTimeoutSettings),
    ));
    expect(markup).toContain(`Default (${rooms ? 45 : 5} min)`);
    expect(markup).toContain('value="30" selected');
    expect(markup).toMatch(new RegExp(`id="room-turn-timeout"[^>]*value="${rooms ? 45 : 5}"`));
  });

  it("offers 30 minutes for this conversation and shows the group default", () => {
    const markup = renderToStaticMarkup(createElement(
      StoreProvider,
      null,
      createElement(ConversationTurnLimit, { group: room([{ threadId: "launch", title: "Launch", createdAt: 1 }]) }),
    ));
    expect(markup).toContain('data-testid="conversation-turn-limit"');
    expect(markup).toContain("Default (5 min)");
    expect(markup).toContain("30 minutes");
    expect(markup).toContain("selected");
    expect(markup).toContain('value="default"');
  });

  it("selects a saved 30 minute limit on that conversation only", () => {
    const markup = renderToStaticMarkup(createElement(
      StoreProvider,
      null,
      createElement(ConversationTurnLimit, {
        group: room([
          { threadId: "launch", title: "Launch", createdAt: 1, turnTimeoutMinutes: 30 },
          { threadId: "other", title: "Other", createdAt: 2 },
        ]),
      }),
    ));
    expect(markup).toContain('value="30" selected');
  });
});
