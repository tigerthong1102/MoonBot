// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { advisoryPrefix, roomQuestion } from "@/lib/replies";
import { CouncilPicker } from "./CouncilPicker";

import { boardRoster } from "./KenBoardSetup";
import { RoomStatusButton, taskPhase } from "./KenTaskStatus";
import type { Group, GroupTask } from "@/state/store";

const bots = [
  { id: "k1", name: "Lead", councilRole: "Ken" },
  { id: "k2", name: "Second", councilRole: "Ken" },
  { id: "a", name: "A", councilRole: "GPT" },
  { id: "b", name: "B", councilRole: "GPT" },
  { id: "c", name: "C", councilRole: "Claude" },
] as const;
const save = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api: save }));
const dispatch = vi.hoisted(() => vi.fn());
vi.mock("@/state/store-select", () => ({ useStoreSelector: () => bots, useStoreDispatch: () => dispatch }));

it("displays the question in a room without changing the stored command or other text", () => {
  for (const prefix of ["/council --board ", "/council --board-twin ", "/twin "]) {
    const question = "Phân tích chi phí\nGiữ 20% dự phòng.";
    expect(roomQuestion(prefix + question)).toBe(question);
    expect(roomQuestion(prefix)).toBe(prefix);
    expect(roomQuestion("Example " + prefix + question)).toBe("Example " + prefix + question);
  }
});

it("preselects only missing roles and does not substitute a second model from the same family", () => {
  expect(boardRoster([...bots], []).add).toEqual(["a", "c"]);
  expect(boardRoster([...bots], ["k1", "k2", "b", "c"]).complete).toBe(false);
  expect(boardRoster([...bots], ["k1", "k2", "b", "c"], "k2").complete).toBe(true);
  const models = ["gpt-one", "gpt-two", "openai/GPT-one", "gpt-other", "claude-one"];
  const candidates = bots.map((bot, index) => ({ ...bot, modelSelection: { model: models[index]! } }));
  expect(boardRoster(candidates, ["k1", "a"])).toEqual({ add: ["b", "c"], complete: true });
  expect(boardRoster([...bots], ["k2", "b"])).toEqual({ add: ["c"], complete: true });
  expect(boardRoster(bots.slice(0, 4), ["k1"])).toEqual({ add: ["a"], complete: false });
});

it("shows the current task only, keeps stale edits out and never calls a reply completed", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const active = { threadId: "two", title: "Current task", createdAt: 123, kenPulse: "reply" } as GroupTask;
  expect(taskPhase(active)).toBe("question.status.answered");
  expect(taskPhase({ ...active, closedAt: 987 })).toBe("task.closed");
  const render = (at: number) => flushSync(() => root.render(createElement(RoomStatusButton, {
    group: { messages: [], defaultResponder: { kind: "auto" }, bulletin: "", unread: false, createdAt: 123,
      id: "team", name: "One", threadId: active.threadId, kenBoardState: "ready", memberIds: ["k2", "b"],
      tasks: [{ ...active, threadId: "one", title: "Sibling" }, { ...active,
        kenBrief: { progress: "Reviewed", blocker: "Missing quote", next: "Call", at } }],
    } satisfies Group,
  })));
  try {
    render(456);
    flushSync(() => container.querySelector<HTMLButtonElement>("[data-thread-status]")!.click());
    const dialog = document.querySelector("dialog")!;
    expect(dialog.textContent).toContain("Current task");
    expect(dialog.textContent).not.toContain("Sibling");
    expect(dialog.textContent).toContain("Missing quote");
    expect(dialog.querySelector("textarea")).toBeNull();
    flushSync(() => Array.from(dialog.querySelectorAll<HTMLButtonElement>("footer button")).at(-1)!.click());
    expect([...dialog.querySelectorAll("textarea")].map(f => f.value)).toEqual(["Reviewed", "Missing quote", "Call"]);
    render(789);
    expect(dialog.querySelector("[role=alert]")).not.toBeNull();
    expect(dialog.querySelector("textarea")!.disabled).toBe(true);
  } finally { root.unmount(); container.remove(); }
});

it("activates with one switch, preserves the question and requires a successful setup before enabling", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const question = " Kiểm tra đề xuất\nGiữ quỹ dự phòng.";
  let text = question;
  const render = (kenBoardState: Group["kenBoardState"] = "ready", threadId = "one") => flushSync(() =>
    root.render(createElement(CouncilPicker, { key: threadId, text, board: true,
      group: { id: "team", name: "One", threadId, tasks: [{ threadId, title: "Task", createdAt: 10 }], kenBoardState, memberIds: ["k2", "b"] } as Group,
      edit: next => { text = next; } })));
  const toggle = () => flushSync(() => container.querySelector("input")!.click());
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("dialog button:not([aria-label])")];
  try {
    render();
    expect(container.textContent).toBe("AI CouncilAI Twin");
    expect(container.querySelectorAll('[role="switch"]')).toHaveLength(2);
    toggle();
    expect(text).toBe("/council --board " + question);
    expect(text.slice(advisoryPrefix(text).length)).toBe(question);
    render();
    toggle();
    expect(text).toBe(question);
    render("setup");
    toggle();
    expect(document.querySelector("dialog")).toBeTruthy();
    const options = document.querySelectorAll<HTMLInputElement>("dialog input");
    expect([...options].map(x => x.disabled)).toEqual([true, false, true, false, false]);
    expect(text).toBe(question);
    flushSync(() => buttons()[0]!.click());
    expect(document.querySelector("dialog")).toBeNull();
    expect(save).not.toHaveBeenCalled();
    toggle();
    save.mockRejectedValueOnce(new Error("Access refused"));
    buttons()[1]!.click();
    await vi.waitFor(() => expect(document.querySelector("dialog")?.textContent).toContain("Access refused"));
    expect(text).toBe(question);
    save.mockResolvedValueOnce({ group: { kenBoardState: "ready" } });
    buttons()[1]!.click();
    await vi.waitFor(() => expect(text).toBe("/council --board " + question));
    expect(JSON.parse(save.mock.calls[1]![1].body)).toEqual({ expectedMemberIds: ["k2", "b"], expectedKenBoardIds: [], kenBoardIds: ["k2", "b", "c"], memberIds: ["k2", "b", "c"] });
    render();
    container.querySelectorAll("input")[1]!.click();
    expect(text).toBe("/council --board-twin " + question);
    expect(text.slice(advisoryPrefix(text).length)).toBe(question);
    render();
    expect(container.querySelector("small")).toBeNull();
    expect(container.querySelectorAll("input:checked")).toHaveLength(2);
    container.querySelectorAll("input")[1]!.click();
    expect(text).toBe("/council --board " + question);
    render();
    toggle();
    expect(text).toBe(question);
    render();
    const settings = () => flushSync(() => container.querySelector("button")!.click());
    settings();
    const [trigger, ...items] = container.querySelectorAll("button");
    expect(trigger?.classList.contains("touch:size-11")).toBe(true);
    expect(items.map(b => b.textContent)).toEqual(["AI Council", "AI Twin"]);
    expect(items.every(b => b.classList.contains("touch:min-h-11"))).toBe(true);
    flushSync(() => container.querySelectorAll("button")[2]!.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "toggleAppSettings", open: true, section: "aiTwin" });
    settings();
    flushSync(() => container.querySelectorAll("button")[1]!.click());
    expect(document.querySelector("dialog")).toBeTruthy();
    flushSync(() => document.querySelectorAll<HTMLInputElement>("dialog input")[3]!.click());
    flushSync(() => document.querySelectorAll<HTMLInputElement>("dialog input")[2]!.click());
    save.mockResolvedValueOnce({ group: { kenBoardState: "ready" } });
    buttons()[1]!.click();
    await vi.waitFor(() => expect(document.querySelector("dialog")).toBeNull());
    expect(JSON.parse(save.mock.calls[2]![1].body)).toEqual({ expectedMemberIds: ["k2", "b"], expectedKenBoardIds: [],
      kenBoardIds: ["k2", "c", "a"], memberIds: ["k2", "b", "c", "a"] });
    expect(text).toBe(question);
    render("setup");
    toggle();
    render("setup", "two");
    expect(document.querySelector("dialog")).toBeNull();
    expect(text).toBe(question);
  } finally {
    root.unmount();
    container.remove();
  }
});
