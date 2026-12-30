import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Message } from "@/state/store";

vi.mock("@/lib/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: {}, dispatch: vi.fn() }) }));
const { WorkBotRoutingStatus } = await import("./WorkBotRoutingStatus");

it("tells the person to restart when cleanup could not safely finish", () => {
  const message = { id: "fixture", role: "user", kind: "text", text: "fixture", workBotRouting: { state: "dispatching", recoveryBlocked: true } } as Message;
  const html = renderToStaticMarkup(createElement(WorkBotRoutingStatus, { message, botId: "bot", threadId: "thread", dispatch: vi.fn() }));
  expect(html).toContain("server.workBot.restartToRecover");
  expect(html).not.toContain("chat.stop");
});

it("shows a red review warning for staged work", () => {
  const message = { id: "fixture", role: "user", kind: "text", text: "fixture", workBotReviewHold: true } as Message;
  const html = renderToStaticMarkup(createElement(WorkBotRoutingStatus, { message, botId: "bot", threadId: "thread", dispatch: vi.fn() }));
  expect(html).toContain("text-danger");
  expect(html).toContain("workBotRouting.held_for_review");
  const copied = { ...message, workBotCopy: { sourceThreadId: "source", sourceMessageId: "old", requestMessageId: "request" } };
  expect(renderToStaticMarkup(createElement(WorkBotRoutingStatus, { message: copied, botId: "bot", threadId: "thread", dispatch: vi.fn() }))).toBe("");
});

it("shows a localized handoff status only for complete markers on copied rows", async () => {
  const { workBotCopyText } = await import("./WorkBotRoutingStatus");
  const { workBotMarkers } = await import("../../shared/work-bot-markers");
  const copy = { workBotCopy: { sourceThreadId: "source", sourceMessageId: "old", requestMessageId: "request" } };
  for (const [kind, text] of Object.entries(workBotMarkers)) {
    const expected = new Map([
      ["assigned", "assignedCopy"], ["held", "heldCopy"], ["heldCopy", "heldCopy"],
      ["cancelled", "stoppedCopy"], ["interrupted", "interrupted"], ["uncertain", "interrupted"],
    ]).get(kind);
    expect(workBotCopyText(copy, text)).toBe("workBotRouting." + expected);
    expect(workBotCopyText({}, text)).toBe(text);
    expect(workBotCopyText(copy, "Quoted " + text)).toBe("Quoted " + text);
  }
});

it("collapses consecutive assignment placeholders only within the same handoff", async () => {
  const { assignedCopyRuns, useAssignedCopies } = await import("./WorkBotRoutingStatus");
  const { workBotMarkers } = await import("../../shared/work-bot-markers");
  const row = (id: string, patch: Partial<Message> = {}) => ({
    kind: "message" as const, message: { id, at: 1, kind: "text", role: "user", text: workBotMarkers.assigned,
      workBotCopy: { requestMessageId: "request", sourceThreadId: "first", sourceMessageId: id }, ...patch } as Message,
  });
  const copies = [row("1"), row("2"), row("3"), row("4")];
  function Handoff() {
    const render = useAssignedCopies(copies, 0, false, "first", null, undefined, null, null);
    return createElement("div", null, render((_item, _index, summary) => summary?.wrap("detail")));
  }
  const html = renderToStaticMarkup(createElement(Handoff));
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("touch:min-h-[44px]");
  expect(html).not.toContain("detail");
  const review = copies.map(item => row(item.message.id, { workBotReviewHold: true }));
  review.push(row("5", { workBotCopy: undefined, workBotReviewHold: true, text: "Review this order" }));
  expect([...assignedCopyRuns(review, 0, false, new Set())]).toEqual([[0, 4], [1, 0], [2, 0], [3, 0]]);
  expect([...assignedCopyRuns(copies, 0, true, new Set())]).toEqual([[0, 4], [1, 0], [2, 0], [3, 0]]);
  expect([...assignedCopyRuns(copies, 1, true, new Set(["3"]))]).toEqual([]);
  for (const patch of [
    { text: workBotMarkers.held }, { workBotCopy: undefined }, { text: "Real message" }, { replyToId: "1" },
    { workBotCopy: { sourceThreadId: "first", requestMessageId: "other", sourceMessageId: "2" } },
    { workBotCopy: { sourceThreadId: "other", requestMessageId: "request", sourceMessageId: "2" } },
    { at: 86400001 }, { workBotReviewHold: true },
  ] satisfies Partial<Message>[]) {
    expect(assignedCopyRuns([copies[0], row("2", patch), copies[2]], 0, false, new Set()).size).toBe(0);
  }
});
