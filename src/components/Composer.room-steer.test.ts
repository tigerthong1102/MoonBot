// @vitest-environment happy-dom
// A queued room message steers or stays queued; it never stops the room's turn and the work its head handed out.
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";

const STEERS = "engine-that-steers";
const WAITS = "engine-that-waits";
const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), room: null as unknown }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: {
      ...original.initialState,
      bots: [head, member],
      groups: [fixture.room],
      pendingQueued: { "room-thread": [{ queueId: "q1", text: "use the smaller model" }] },
      instances: [
        { instanceId: STEERS, driverKind: "claudeAgent", displayName: "Claude", capabilities: { queueing: true } },
        { instanceId: WAITS, driverKind: "grok", displayName: "Grok", capabilities: { queueing: false } },
      ],
    },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("./CallView", () => ({ CallButton: () => null }));
vi.mock("./GroupCallView", () => ({ GroupCallButton: () => null }));

import { appendDraftAttachments } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { Composer } from "./Composer";

const head: Bot = {
  id: "head", threadId: "head-thread", name: "Atlas", title: "", description: "",
  color: "purple", notifications: false, unread: false, busy: false, messages: [], approvalMode: "ask",
  modelSelection: { instanceId: STEERS, model: "fake" },
};
const member: Bot = { ...head, id: "member", threadId: "member-thread", name: "Juniper", modelSelection: { instanceId: WAITS, model: "fake" } };
const room = (busyBotId: string | null): Group => ({
  id: "room", threadId: "room-thread", name: "Launch planning", memberIds: [head.id, member.id],
  defaultResponder: { kind: "member", botId: head.id }, bulletin: "", unread: false,
  createdAt: 1, setupCompletedAt: 1, messages: [], working: true, busyBotId,
});

let root: Root;
let container: HTMLDivElement;
const render = (group: Group) => {
  fixture.room = group;
  flushSync(() => root.render(createElement(Composer, { group, members: [head, member] })));
};
const dispatched = () => fixture.dispatch.mock.calls.map(([action]) => (action as { type: string }).type);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the draft clean while sending the selected advisor exactly once in the current room", async () => {
  const group: Group = { ...room(null), working: false, councilAvailable: true, kenBoardAvailable: true, kenBoardState: "ready" };
  render(group);
  const editor = container.querySelector("textarea")!;
  const question = "Compare capacity with 12 hours in reserve";
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, question);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const toggles = () => container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
  expect(toggles()).toHaveLength(2);
  flushSync(() => toggles()[0]!.click());
  expect(editor.value).toBe(question);
  expect(toggles()[0]!.getAttribute("aria-checked")).toBe("true");
  flushSync(() => toggles()[1]!.click());
  expect(toggles()[0]!.getAttribute("aria-checked")).toBe("true");
  expect(toggles()[1]!.getAttribute("aria-checked")).toBe("true");
  expect(editor.value).toBe(question);
  flushSync(() => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })));
  await vi.waitFor(() => expect(dispatched()).toContain("sendGroup"));
  const sends = fixture.dispatch.mock.calls.map(([action]) => action).filter(action => action.type === "sendGroup");
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({ threadId: group.threadId, text: "/council --board-twin " + question });
  expect(editor.value).toBe("");
  expect(toggles()[0]!.getAttribute("aria-checked")).toBe("false");
});

it.each([0, 1])("keeps attachment-only drafts out of ordinary group sends for advisor %i", async index => {
  const group: Group = { ...room(null), threadId: "guard-" + index, working: false,
    councilAvailable: true, kenBoardAvailable: true, kenBoardState: "ready" };
  render(group);
  const toggle = container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[index]!;
  flushSync(() => toggle.click());
  flushSync(() => appendDraftAttachments("group:room:" + group.threadId, [{ kind: "paste", id: "p1", text: "private", size: 7, lines: 1 }]));
  const editor = container.querySelector("textarea")!;
  expect(editor.value).toBe("");
  flushSync(() => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true })));
  await vi.waitFor(() => expect(container.textContent).toContain(t("server.roomCouncil.textOnly")));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(dispatched()).not.toContain("sendGroup");
});

describe("a queued message in a working room", () => {
  it("steers when no bot is marked busy, instead of stopping the room", () => {
    render(room(null));
    const steer = [...container.querySelectorAll("button")].find((button) => button.textContent === "Steer");
    expect(container.textContent).not.toContain("Stop and send");
    flushSync(() => steer!.click());
    expect(dispatched()).toContain("steerGroupQueued");
    expect(dispatched()).not.toContain("interruptGroup");
  });

  it("stays queued and says so when the busy bot cannot take a steer", () => {
    render(room(member.id));
    expect(container.textContent).not.toContain("Stop and send");
    expect(container.textContent).not.toMatch(/\bSteer\b/);
    expect(container.textContent).toContain("Queued. Sends when the room's current turn finishes.");
    expect(dispatched()).not.toContain("interruptGroup");
  });
});
