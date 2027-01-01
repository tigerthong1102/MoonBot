// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { advisoryPrefix, roomQuestion } from "@/lib/replies";
import { intlLocale } from "@/lib/i18n";
import { KenCycle } from "./KenCycle";
import { CouncilPicker } from "./CouncilPicker";

import { boardRoster } from "./KenBoardSetup";
import { RoomMoreMenu } from "./RoomMoreMenu";
import { KenTaskStatus, statusAvailable, taskPhase } from "./KenTaskStatus";
import type { Group, GroupTask, Message } from "@/state/store";

vi.mock("./room-feed/use-room-feed", () => ({ useRoomFeed: () => false }));
const bots = [
  { id: "k1", name: "Lead", councilRole: "Ken" },
  { id: "k2", name: "Second", councilRole: "Ken" },
  { id: "a", name: "A", councilRole: "GPT" },
  { id: "b", name: "B", councilRole: "GPT" },
  { id: "c", name: "C", councilRole: "Claude" },
] as const;
const save = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api: save }));
const dispatch = vi.hoisted(() => vi.fn((action: { type: string; ready?(): void }) => { if (action.type === "settleBoard") action.ready?.(); }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/state/store-select", () => ({ useStoreSelector: () => bots.map(b => ({ ...b, modelSelection: { instanceId: "test", model: b.councilRole } })), useStoreDispatch: () => dispatch }));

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
  const render = (at: number) => flushSync(() => root.render(createElement(RoomMoreMenu, {
    group: { messages: [{ id: "decision", role: "bot", kind: "text", text: "Verified balance", kenDecision: "solo", at: 500 }], defaultResponder: { kind: "auto" }, bulletin: "", unread: false, createdAt: 123,
      id: "team", name: "One", threadId: active.threadId, kenBoardState: "ready", memberIds: ["k2", "b"],
      tasks: [{ ...active, threadId: "one", title: "Sibling" }, { ...active,
        kenBrief: { progress: "Reviewed", blocker: "Missing quote", next: "Call", at } }],
    } satisfies Group,
  })));
  try {
    render(456);
    flushSync(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    flushSync(() => document.querySelector<HTMLButtonElement>('[data-menu-key="status"]')!.click());
    const dialog = document.querySelector("dialog")!;
    expect(dialog.classList.contains("ui-modal")).toBe(true);
    expect(dialog.textContent).toContain("Current task");
    expect(dialog.textContent).not.toContain("Sibling");
    expect(dialog.textContent).toContain("Missing quote");
    expect(dialog.querySelector("textarea")).toBeNull();
    expect(dialog.textContent).toContain("Verified balance");
    const touchActions = () => dialog.querySelectorAll("button.ui-button.touch\\:min-h-11.touch\\:min-w-11");
    expect(touchActions()).toHaveLength(3);
    flushSync(() => Array.from(dialog.querySelectorAll<HTMLButtonElement>("footer button")).at(-1)!.click());
    expect([...dialog.querySelectorAll("textarea")].map(f => f.value)).toEqual(["Reviewed", "Missing quote", "Call"]);
    expect(touchActions()).toHaveLength(2);
    render(789);
    expect(dialog.querySelector("[role=alert]")).not.toBeNull();
    expect(dialog.querySelector("textarea")!.disabled).toBe(true);
  } finally { root.unmount(); container.remove(); }
});

it("keeps the Ken calculation intact in the bold report heading and the explanation", () => {
  const root = createRoot(document.createElement("div"));
  const group = { id: "team", name: "Scope" } as Group;
  const task = { threadId: "fork", title: "Displayed", createdAt: 123 } as GroupTask;
  const text = "**10%×300=30 USD** Check 20%×300=60";
  const messages = [{ id: "ken", role: "bot", kind: "text", kenDecision: "solo", text, at: 456 }] as Message[];
  try {
    flushSync(() => root.render(createElement(KenTaskStatus, { group, task, close() {}, messages })));
    const line = [...document.querySelectorAll("dialog p")].find(p => p.textContent === "10%×300=30 USD Check 20%×300=60");
    expect(line?.querySelectorAll("strong wbr")).toHaveLength(2);
    expect(line?.querySelectorAll('bdi[dir="ltr"]')).toHaveLength(2);
    expect(line?.querySelectorAll('bdi > bdo[dir="ltr"]')).toHaveLength(2);
    expect(line?.querySelectorAll("wbr")).toHaveLength(4);
    expect(messages[0].text).toBe(text);
  } finally { root.unmount(); }
});

it("binds operating reviews to the visible task when the group is focused elsewhere", async () => {
  const root = createRoot(document.createElement("div"));
  const group = { id: "team", threadId: "main", name: "Scope", kenBoardState: "ready", kenReviewsAvailable: true } as Group;
  const task = { threadId: "fork", title: "Displayed", createdAt: 123 } as GroupTask;
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockResolvedValue({ seats: [] });
    flushSync(() => root.render(createElement(KenTaskStatus, { group, task, close() {}, messages: [] })));
    const review = document.querySelector<HTMLDetailsElement>("dialog details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith("/api/ken-reviews/team/fork"));
    expect(save).not.toHaveBeenCalledWith("/api/ken-reviews/team/main");
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it("focuses the first status field and identifies who can read every note", () => {
  const root = createRoot(document.createElement("div"));
  const task = { threadId: "fork", title: "Displayed", createdAt: 123 } as GroupTask;
  const group = { id: "team", threadId: "main", name: "Scope" } as Group;
  try {
    flushSync(() => root.render(createElement(KenTaskStatus, { group, task, close() {}, messages: [] })));
    const edit = document.querySelector<HTMLButtonElement>("dialog footer button:last-child")!;
    flushSync(() => edit.click());
    const fields = document.querySelectorAll<HTMLTextAreaElement>("dialog textarea");
    expect(fields.length).toBe(3);
    expect(document.activeElement).toBe(fields[0]);
    for (const field of fields) {
      const description = field.getAttribute("aria-describedby")!;
      expect(document.getElementById(description)?.textContent).toContain("AI");
    }
  } finally {
    root.unmount();
  }
});

it("keeps an existing review manageable without a CEO and hides unsupported workspaces", async () => {
  const root = createRoot(document.createElement("div"));
  const task = { threadId: "fork", title: "Displayed", createdAt: 123 } as GroupTask;
  const show = (enabled?: boolean, closedAt?: number) => {
    const group = { id: "team", threadId: "main", name: "Scope", kenBoardState: "none", kenReviewsAvailable: enabled } as Group;
    flushSync(() => root.render(createElement(KenTaskStatus, { group, task: { ...task, closedAt }, close() {}, messages: [] })));
    return document.querySelector<HTMLDetailsElement>("dialog details");
  };
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockReset();
    expect(show()).toBeNull();
    expect(show(false, 1234)).toBeNull();
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValue({ seats: [], schedule: { state: "blocked", members: [], due: Date.now(),
      config: { goal: "Retain", staff: [], advisers: [], chair: "former-ceo" } } });
    const review = show(true)!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(review.querySelectorAll("button").length).toBeGreaterThanOrEqual(3));
    expect(save).toHaveBeenCalledWith("/api/ken-reviews/team/fork");
    expect(show(false)).toBeNull();
    vi.stubGlobal("ogb", { platform: "darwin", remoteClient: { active: true } });
    expect(show(true)).toBeNull();
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it("offers only removal for archived reviews even when the last snapshot predates archival", async () => {
  const root = createRoot(document.createElement("div"));
  const task = { threadId: "fork", title: "Archived review", createdAt: 123, archivedAt: 999 } as GroupTask;
  const group = { id: "team", threadId: "fork", name: "Scope", tasks: [task], kenReviewsAvailable: true } as Group;
  try {
    vi.stubGlobal("ogb", { platform: "darwin", remoteClient: { active: true } });
    expect(statusAvailable(group, task)).toBe(false);
    vi.stubGlobal("ogb", { platform: "darwin" });
    expect(statusAvailable(group, task)).toBe(true);
    expect(statusAvailable({ ...group, dm: true }, task)).toBe(false);
    expect(statusAvailable({ ...group, kenReviewsAvailable: false }, task)).toBe(false);
    save.mockResolvedValue({ seats: [], schedule: { state: "waiting", members: [], due: Date.now(),
      config: { goal: "Record", staff: [], advisers: [], chair: "former-ceo" } } });
    flushSync(() => root.render(createElement(KenTaskStatus, { group, task, close() {}, messages: [] })));
    const review = document.querySelector<HTMLDetailsElement>("dialog details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(review.querySelector("button")).not.toBeNull());
    expect(taskPhase(task)).toBe("kenGoal.archived");
    expect(review.querySelectorAll("button")).toHaveLength(1);
    expect(document.querySelectorAll("dialog footer button")).toHaveLength(1);
    flushSync(() => review.querySelector("button")!.click());
    expect(review.querySelectorAll("button")).toHaveLength(2);
    expect([...review.querySelectorAll("button")].map(b => b.textContent)).toEqual(["Cancel", "Confirm · Delete · Scheduled reviews"]);
    const target = review.querySelector("button[aria-describedby]")!.getAttribute("aria-describedby")!;
    expect(document.getElementById(target)?.textContent).toBe("Record");
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it("allows the owner to replace removed staff and advisers without silently appointing anyone", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    const seats = ["ken", "retained", "new-ops", "original", "new-adviser"].map(id => ({
      id, name: id, specialty: id, model: "selected-" + id, connection: "current", instance: "source", chair: id === "ken",
    }));
    save.mockResolvedValue({ seats, schedule: { state: "paused", due: Date.now(), members: seats,
      config: { chair: "ken", staff: ["retained", "removed-ops"], advisers: ["original", "removed-seat"],
        goal: "Margin", unit: "EUR", warning: 8, everyDays: 30, seats: 2 } } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "fork", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.querySelector("button")).toBeTruthy());
    flushSync(() => node.querySelector("button")!.click());
    const saveButton = node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(saveButton.disabled).toBe(true);
    const sections = node.querySelectorAll("form section");
    const choose = (index: number, id: string) => {
      const el = Array.from(sections[index]!.querySelectorAll("label")).find(l => l.querySelector("bdi")?.textContent === id)!;
      const input = el.querySelector("input")!;
      expect(input.checked).toBe(false);
      flushSync(() => input.click());
    };
    choose(0, "new-ops");
    expect(saveButton.disabled).toBe(true);
    choose(1, "new-adviser");
    expect(saveButton.disabled).toBe(false);
    flushSync(() => node.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })));
    await vi.waitFor(() => expect(node.querySelector("form")).toBeNull());
    const sent = JSON.parse(save.mock.calls.find(call => call[1]?.method === "POST")![1].body);
    expect(sent.data.staff).toEqual(["retained", "new-ops"]);
    expect(sent.data.advisers).toEqual(["original", "new-adviser"]);
    expect(sent.approval.map((p: { id: string }) => p.id)).toEqual(seats.map(p => p.id));
  } finally {
    root.unmount();
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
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
  const toggle = () => flushSync(() => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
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
    expect(document.querySelector("dialog.ui-modal")).toBeTruthy();
    const options = document.querySelectorAll<HTMLInputElement>("dialog input[type=checkbox]");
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
    save.mockResolvedValueOnce({ group: { kenBoardState: "ready", kenBoardIds: ["k2", "b", "c"] } });
    buttons()[1]!.click();
    await vi.waitFor(() => expect(text).toBe("/council --board " + question));
    expect(JSON.parse(save.mock.calls[1]![1].body)).toEqual({ expectedMemberIds: ["k2", "b"], expectedKenBoardIds: [], expectedKenBoardTasks: {}, kenBoardTasks: {},
      expectedKenBoardModels: [["k2", "test", "Ken"], ["b", "test", "GPT"], ["c", "test", "Claude"]],
      kenBoardIds: ["k2", "b", "c"], memberIds: ["k2", "b", "c"] });
    render();
    container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1]!.click();
    expect(text).toBe("/council --board-twin " + question);
    expect(text.slice(advisoryPrefix(text).length)).toBe(question);
    render();
    expect(container.querySelector("small")).toBeNull();
    expect(container.querySelectorAll('[role="switch"][aria-checked="true"]')).toHaveLength(2);
    container.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1]!.click();
    expect(text).toBe("/council --board " + question);
    render();
    toggle();
    expect(text).toBe(question);
    render();
    const settings = () => flushSync(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    const key = (key: string) => flushSync(() =>
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
    trigger.focus();
    key("ArrowDown");
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    await vi.waitFor(() => expect(document.activeElement).toBe(items[0]));
    for (const [name, index] of [["ArrowUp", 1], ["ArrowDown", 0], ["End", 1], ["Home", 0], ["a", 1], ["a", 0]] as const) {
      key(name);
      expect(document.activeElement).toBe(items[index]);
    }
    key("Escape");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    settings();
    expect(trigger?.classList.contains("touch:size-11")).toBe(true);
    expect(items.map(b => b.textContent)).toEqual(["AI Council", "AI Twin"]);
    expect(items.every(b => b.classList.contains("touch:min-h-11"))).toBe(true);
    flushSync(() => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1]!.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "toggleAppSettings", open: true, section: "aiTwin" });
    settings();
    flushSync(() => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[0]!.click());
    for (const target of document.querySelectorAll("dialog label, dialog button")) {
      expect(target.classList.contains(target.hasAttribute("aria-label") ? "touch:size-11" : "touch:min-h-11")).toBe(true);
    }
    expect(document.querySelector("dialog")).toBeTruthy();
    flushSync(() => document.querySelectorAll<HTMLInputElement>("dialog input[type=checkbox]")[3]!.click());
    flushSync(() => document.querySelectorAll<HTMLInputElement>("dialog input[type=checkbox]")[2]!.click());
    save.mockResolvedValueOnce({ group: { kenBoardState: "ready", kenBoardIds: ["k2", "c", "a"] } });
    buttons()[1]!.click();
    await vi.waitFor(() => expect(document.querySelector("dialog")).toBeNull());
    expect(JSON.parse(save.mock.calls[2]![1].body)).toEqual({ expectedMemberIds: ["k2", "b"], expectedKenBoardIds: [], expectedKenBoardTasks: {}, kenBoardTasks: {},
      expectedKenBoardModels: [["k2", "test", "Ken"], ["c", "test", "Claude"], ["a", "test", "GPT"]],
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

it("counts distinct adviser models against the chosen panel size and shows the projected cash warning", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    const seats = ["ken", "finance", "ops", "a", "b", "same", "c"].map(id => ({
      id, name: id, specialty: id, chair: id === "ken", model: id === "same" ? "vendor/A" : id, instance: "source",
    }));
    save.mockResolvedValue({ seats, schedule: {
      state: "waiting", due: Date.now(), members: seats, ratings: [], count: 1,
      config: { chair: "ken", staff: ["finance", "ops"], advisers: ["a", "b", "same"], goal: "Margin",
        unit: "USD", warning: 10, everyDays: 14, seats: 3 },
      last: { asOf: Date.now(), headroom: 70, accounts: {}, operations: {}, decision: { pick: 0, next: "Check the deposit." }, advice: [],
        delay: { spareCash: -60, warning: 10, switches: [
          { pick: 1, days: [30], spareCash: 40, netDelta: 58, baselineDelta: -7, signals: ["DOCK"] },
          { pick: 1, days: [90, 365], spareCash: 40, netDelta: -7, opportunity: { pick: 2, cost: 6 } },
          { pick: 2, days: [30], spareCash: 50, netDelta: -1 },
        ] },
        evidence: { checks: [], options: [
          { pick: 0, spareCash: 10, fundingGap: 60, plan: { jobs: ["A"], cover: null } },
          { pick: 1, spareCash: 40, plan: { jobs: ["SAFE"], cover: null } },
          { pick: 2, spareCash: 50, plan: { jobs: [], cover: "A" } }] },
        analysis: { options: [{ jobs: ["A"], cover: null, expected: [1, 2, 3] }, { jobs: ["SAFE"], cover: null, expected: [-6, -5, -4] },
          { jobs: [], cover: "A", expected: [0, 1, 2] }], risks: [], costsOfInaction: [0, 0, 0] } },
    } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "demo", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.textContent).toContain("10 USD"));
    expect(node.querySelector('[role="status"]')?.textContent).toContain("60 USD");
    const delayed = [...node.querySelectorAll("[role=status]")].find(el => el.textContent?.startsWith("Cash above the floor if funding is late"))!;
    expect([...delayed.querySelectorAll("bdi")].map(el => el.textContent)).toEqual(["-60 USD", "10 USD"]);
    expect(delayed.textContent).toContain("Alert when cash above the floor falls to · 10 USD");
    expect(node.textContent).toMatch(/Next step · Check the deposit\..*Financial comparison only/);
    expect(node.textContent).toContain("Financial comparison only. Verify approval before switching.");
    expect(node.textContent).toContain("Maximum expected gain over inaction");
    const cashChanges = [...node.querySelectorAll("p")].filter(p => p.textContent?.includes("Cash change vs Ken"));
    expect(cashChanges.map(p => p.querySelector("bdi")?.textContent)).toEqual(["+100 USD", "+110 USD"]);
    for (const change of cashChanges) {
      const amount = change.querySelector("bdi")!;
      expect(amount.classList.contains("inline-block")).toBe(true);
      expect(amount.classList.contains("max-w-full")).toBe(true);
    }
    const cost = cashChanges[0]!.parentElement!.querySelector<HTMLButtonElement>("button[aria-controls]")!;
    expect(cost.classList.contains("touch:min-h-11")).toBe(true);
    expect(cost.textContent).toContain("Opportunity cost · 6 USD");
    const chevron = cost.querySelector("svg")!;
    expect(chevron.getAttribute("width")).toBe("12");
    expect(chevron.getAttribute("aria-hidden")).toBe("true");
    const basis = document.getElementById(cost.getAttribute("aria-controls")!)!;
    expect(basis.textContent).toContain("Risk control · A");
    expect(basis.classList.contains("mt-1.5")).toBe(true);
    expect(cost.getAttribute("aria-expanded")).toBe("false");
    expect(basis.hidden).toBe(true);
    for (const expanded of [true, false]) {
      flushSync(() => cost.click());
      expect(cost.getAttribute("aria-expanded")).toBe(String(expanded));
      expect(chevron.classList.contains("rotate-180")).toBe(expanded);
      expect(basis.hidden).toBe(!expanded);
    }
    expect(cashChanges[1]!.parentElement!.querySelector("button[aria-controls]")).toBeNull();
    expect(cashChanges[0]!.parentElement!.textContent).toMatch(/SAFE.*30 days.*DOCK.*\+58 USD.*90 days.*365 days.*-7 USD/);
    expect(node.textContent).toContain("Risk control · A");
    expect(node.textContent).toMatch(/SAFE.*40 USD.*Estimates from the statement.*-7 USD.*If this rate applies.*DOCK.*\+58 USD/);
    flushSync(() => [...node.querySelectorAll("button")].find(b => b.textContent?.endsWith("· Scheduled reviews"))!.click());
    const submit = node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(node.querySelector('form [role="status"]')?.textContent).toContain("2/3");
    const adviser = [...node.querySelectorAll("form section")[1]!.querySelectorAll("label")]
      .find(l => l.querySelector("bdi")?.textContent === "c")!;
    flushSync(() => adviser.querySelector("input")!.click());
    expect(submit.disabled).toBe(false);
  } finally {
    root.unmount();
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it("shows the opening time instead of an unusable statement upload", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    const opens = Date.now() + 6 * 86_400_000;
    save.mockResolvedValue({ seats: [], schedule: {
      state: "waiting", pending: false, due: opens + 86_400_000, statementOpensAt: opens, config: { unit: "USD" },
    } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "job", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.querySelector("p bdi")?.textContent).toBe(new Date(opens).toLocaleString(intlLocale(), { dateStyle: "medium", timeStyle: "medium" })));
    expect(node.querySelector("input[type=file]")).toBeNull();
  } finally {
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["statement", "correct", "expired", "cancel", "refused"])("handles a paused owner's %s upload without a paid review", async action => {
  const time = vi.spyOn(Date, "now");
  const intervals = vi.spyOn(globalThis, "setInterval");
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockClear();
    const paused = { seats: [], schedule: {
      key: "paused", revision: 7, state: "paused", pending: false, due: Date.now() + 12 * 3_600_000,
      ratings: [], count: 1, config: { goal: "Continuity", warning: 20, unit: "USD" },
      last: { asOf: Date.now() - 1000, headroom: 90, accounts: {}, operations: {}, decision: { pick: 0 }, advice: [],
        evidence: { checks: [], options: [
          { pick: 0, spareCash: 75, plan: { jobs: ["X"], cover: null } }] },
        analysis: { options: [{ jobs: ["X"], cover: null, expected: [4, 5, 6] }], risks: [], costsOfInaction: [4, 5, 6] } },
    } };
    save.mockResolvedValue(paused);
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "job", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.querySelectorAll("input[type=file]")).toHaveLength(3));
    const label = action === "statement" ? "Scheduled" : "Retry review";
    const input = [...node.querySelectorAll<HTMLInputElement>("input[type=file]")]
      .find(el => el.closest("label")?.textContent?.includes(label))!;
    expect(input.disabled).toBe(false);
    expect(input.closest("label")?.classList.contains("relative")).toBe(true);
    if (action === "expired" || action === "cancel" || action === "refused") {
      const data = { source: "Corrected", asOf: Date.now(), context: "Late edit", unit: "USD", risks: [],
        offers: [{ id: "WORK", cost: 5, eligible: true }] };
      if (action === "expired") time.mockReturnValue(Date.now() + 13 * 3_600_000);
      if (action === "refused") save.mockRejectedValueOnce(new Error("Conflicting revision"));
      const body = action === "expired" ? "{" : JSON.stringify(action === "cancel" ? data : { source: "new" });
      Object.defineProperty(input, "files", { value: [new File([body], "correction.json")] });
      flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
      if (action === "cancel") {
        await vi.waitFor(() => expect(node.textContent).toContain("Late edit"));
        time.mockReturnValue(Date.now() + 13 * 3_600_000);
        flushSync(() => [...node.querySelectorAll("button")].find(b => b.textContent === "Cancel")!.click());
        expect(document.activeElement).toBe(node.querySelector('[data-review-file="statement"]'));
      } else {
        await vi.waitFor(() => expect(node.querySelector('[role="alert"]')).not.toBeNull());
        expect(node.querySelector('[aria-invalid="true"]')).toBeNull();
      }
      expect(input.isConnected).toBe(action === "refused");
      expect(save.mock.calls.filter(call => call[1]?.method === "POST")).toHaveLength(action === "refused" ? 1 : 0);
      return;
    }
    const raw = action === "correct" ? "{" : JSON.stringify({ source: "x".repeat(60000) });
    Object.defineProperty(input, "files", { configurable: true, value: [new File([raw], "invalid.json")] });
    flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("true"));
    const warning = input.closest("label")?.nextElementSibling;
    expect(warning?.getAttribute("role")).toBe("alert");
    expect(input.getAttribute("aria-describedby")).toBe(warning?.id);
    expect(node.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
    expect(save.mock.calls.some(call => call[1]?.method === "POST")).toBe(false);
    const data = { asOf: Date.now(), source: "Fresh ledger", unit: "USD", opening: 120, receipts: 10, payments: 20,
      statement: 110, restricted: 10, due: 5, receivables: 0, floor: 5, capacity: [1], limit: 1, offers: [], risks: [], context: "Review costs" };
    const corrected = action === "correct";
    const fresh = { seats: [], schedule: { ...paused.schedule, revision: 8, pending: true,
      ...(corrected ? { retryConsent: true, due: data.asOf } : {}),
      pendingStatement: { source: data.source, asOf: data.asOf } } };
    save.mockResolvedValueOnce({ ok: true });
    if (corrected) save.mockRejectedValueOnce(new Error("Read unavailable"));
    else save.mockResolvedValueOnce(fresh);
    Object.defineProperty(input, "files", { value: [new File([JSON.stringify(data)], "statement.json")] });
    flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(input.disabled).toBe(true);
    expect(input.nextElementSibling?.classList.contains("peer-disabled:cursor-not-allowed")).toBe(true);
    expect(input.nextElementSibling?.classList.contains("peer-disabled:opacity-45")).toBe(true);
    const posts = () => save.mock.calls.filter(call => call[1]?.method === "POST");
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0]![1].body)).toEqual({ key: "paused", revision: 7, action, data });
    if (corrected) {
      await vi.waitFor(() => expect(node.querySelector('[role="status"]')?.textContent).toContain("Saved"));
      expect(input.disabled).toBe(true);
      const read = intervals.mock.calls.findLast(([, ms]) => ms === 15000)?.[0];
      if (typeof read !== "function") throw new Error("Missing refresh");
      save.mockResolvedValueOnce({});
      await read();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(input.isConnected && input.disabled).toBe(true);
      expect(node.querySelector('[role="status"]')?.textContent).toContain("Saved");
      save.mockResolvedValueOnce(fresh);
      await read();
    }
    await vi.waitFor(() => expect(node.textContent).toContain(data.source));
    expect(node.querySelector('[data-review-file="correct"]')).toBeNull();
    expect(node.textContent).not.toContain("Saved");
    expect(node.querySelector<HTMLInputElement>('[data-review-file="statement"]')?.disabled).toBe(false);
    if (corrected) {
      expect(input.isConnected).toBe(false);
      const retry = node.querySelector<HTMLButtonElement>('[data-review-action="retry"]')!;
      expect(retry.disabled).toBe(false);
      flushSync(() => retry.click());
      expect(node.querySelector('[role="alert"]')?.textContent).toContain("additional charges");
      flushSync(() => [...node.querySelectorAll("button")].find(b => b.textContent === "Cancel")!.click());
    } else expect(node.querySelector('[data-review-action="retry"]')).toBeNull();
    expect(posts()).toHaveLength(1);
    expect(node.querySelector('[aria-invalid="true"]')).toBeNull();
    expect(node.querySelector('[role="alert"]')).toBeNull();
  } finally {
    time.mockRestore();
    intervals.mockRestore();
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it.each([false, true])("keeps prior advice historical after a block or a new goal (superseded %s)", async superseded => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockResolvedValue({ seats: [], schedule: {
      ...(superseded ? { state: "waiting", superseded, pending: false } : { state: "blocked", failure: "expired", pending: true }),
      due: Date.now(), ratings: [], count: 1,
      config: { goal: "Margin", warning: 20, unit: "USD" },
      last: { asOf: Date.now(), headroom: 90, accounts: {}, operations: {}, decision: { pick: 0, basis: "Previous advice 10%×300=30" }, advice: [],
        evidence: { options: [
          { pick: 0, spareCash: 79, plan: { jobs: ["Y"], cover: "H7" } },
          { pick: 1, spareCash: 90, plan: { jobs: ["X"], cover: null } }],
          combined: [{ ids: ["H7", "T"], days: 30, byPick: [34, -50], noAction: -210, withoutOrders: { cover: "H7", expected: -86 } }],
          checks: [{ id: "H7", days: 30, protect: 0, alternative: 1, cases: [
          { origin: "ledger", source: "Latest", trials: 100, affected: 80, net: 69, noAction: -160, withoutOrders: { cover: "H7", expected: -67 } },
        ] }] },
        analysis: { options: [{ jobs: ["Y"], cover: "H7", expected: [81, 73, 67] }, { jobs: ["X"], cover: null, expected: [124, 84, 54] }],
          risks: [{ id: "H7", signal: "Delay", source: "Ledger", loss: [20,60,90], exposure: [200,200,200], avoidedBps: 8000, probabilityBps: [1000,3000,4500] }],
          costsOfInaction: [144,144,157] } },
    } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "job", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.textContent).toContain("Previous advice"));
    if (!superseded) {
      expect(node.querySelector('[role="alert"]')?.textContent).toContain("24");
      expect(node.querySelector("button")!.disabled).toBe(true);
    } else {
      expect(node.querySelector("label code[dir=ltr]")?.textContent).toContain('"offers": [], "risks": []');
    }
    const historical = node.querySelector<HTMLDetailsElement>("details details")!;
    expect(historical.open).toBe(false);
    expect(historical.textContent).toContain("Previous advice 10%×300=30");
    expect(historical.querySelectorAll("wbr")).toHaveLength(2);
    expect(historical.textContent).toContain("H7 + T");
    expect(historical.querySelector("details")?.open).toBe(false);
    expect(historical.textContent).toContain("34 USD");
    expect(historical.textContent).toContain("-86 USD");
    expect(historical.textContent).toContain("-210 USD");
    expect(historical.textContent).toContain("53 USD");
    expect(historical.textContent).toContain("69 USD");
    expect(historical.textContent).toContain("-67 USD");
    expect(historical.textContent).toContain("-160 USD");
  } finally {
    root.unmount();
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it("keeps the statement picker available and prevents a paid retry until selection is renewed", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockResolvedValue({ seats: [], schedule: { key: "restored", revision: 5, state: "paused",
      pending: true, failure: "interrupted", retryConsent: true, selectionRequired: true,
      config: { goal: "Review orders", unit: "CAD" } } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "orders", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.textContent).toContain("Select only verified items"));
    const retry = [...node.querySelectorAll("button")].find(b => b.textContent === "Retry review")!;
    expect(retry.disabled).toBe(true);
    expect(node.querySelector<HTMLInputElement>('[data-review-file="statement"]')?.disabled).toBe(false);
    retry.click();
    expect(save.mock.calls.filter(call => call[1]?.method === "POST")).toHaveLength(0);
  } finally {
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it.each(["budget", "interrupted", "review"])("requires separate consent for the cost of retrying a review after %s", async failure => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockResolvedValue({ seats: [], schedule: { key: "frozen", revision: 4, state: failure === "interrupted" ? "paused" : "blocked",
      failure, invalidDecision: failure === "review", pending: true, pendingStatement: { source: "Revised ledger", asOf: Date.now() },
      config: { goal: "Trial".repeat(100), unit: "CAD" } } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "orders", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    const click = (label: string) => flushSync(() => [...node.querySelectorAll("button")].find(b => b.textContent === label)!.click());
    const posts = () => save.mock.calls.filter(call => call[1]?.method === "POST");
    await vi.waitFor(() => expect(node.textContent).toContain("Retry review"));
    if (failure === "review") expect(node.textContent).toContain("Answer · Rejected · Needs fact checking");
    if (failure === "budget") expect(node.textContent).toContain("Usage cap reached");
    for (const label of ["Delete · New statement", "Delete · Scheduled reviews"]) {
      click(label);
      expect(document.activeElement?.textContent).toBe("Cancel");
      if (label.endsWith("Scheduled reviews")) {
        const remove = [...node.querySelectorAll("button")].find(b => b.textContent === "Confirm · " + label)!;
        expect(document.getElementById(remove.getAttribute("aria-describedby")!)?.textContent).toBe("Trial".repeat(100));
      }
      click("Cancel");
      expect(document.activeElement?.textContent).toBe(label);
      expect(posts()).toHaveLength(0);
    }
    const original = [...node.querySelectorAll("button")].find(b => b.textContent === "Retry review")!;
    click("Retry review");
    expect(original.isConnected).toBe(false);
    expect(document.activeElement?.textContent).toBe("Cancel");
    const confirm = [...node.querySelectorAll("button")].find(b => b.textContent === "Confirm · Retry review")!;
    const [feeId, statementId] = confirm.getAttribute("aria-describedby")!.split(" ");
    const fee = document.getElementById(feeId!);
    expect(document.getElementById(statementId!)?.textContent).toContain("Revised ledger");
    expect(fee?.textContent).toContain("Earlier usage still counts. This may incur additional charges.");
    flushSync(() => confirm.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })));
    expect(posts()).toHaveLength(0);
    expect(node.textContent).toContain("Earlier usage still counts. This may incur additional charges.");
    click("Cancel");
    expect(document.activeElement?.textContent).toBe("Retry review");
    expect(node.textContent).not.toContain("additional charges");
    click("Retry review");
    const parentKey = vi.fn();
    review.addEventListener("keydown", parentKey);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    flushSync(() => document.activeElement!.dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(parentKey).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Retry review");
    expect(node.textContent).not.toContain("additional charges");
    click("Retry review");
    expect(posts()).toHaveLength(0);
    click("Confirm · Retry review");
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0]![1].body)).toMatchObject({ key: "frozen", revision: 4, action: "resume", data: { retry: true } });
  } finally {
    root.unmount();
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it.each([
  { pick: 0, missingCost: null, comparable: true },
  { pick: null, missingCost: null, comparable: false },
  { pick: 0, missingCost: 20, comparable: false },
  { pick: 0, missingCost: undefined, comparable: false },
  { pick: 0, missingCost: 21, comparable: true },
])("keeps the financial ceiling separate from Ken's selection ($pick, omitted cost $missingCost)", async ({pick,missingCost,comparable}) => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockResolvedValue({ seats: [], schedule: { key: "test", state: "waiting", count: 1, ratings: [],
      config: { unit: "CAD", warning: 5 }, members: [], due: Date.now(), last: {
        asOf: Date.now(), source: "Verified ledger", headroom: 20, accounts: { warning: "Matched" },
        operations: { constraint: "One slot" }, decision: { pick, basis: "Verify", next: "Check", reverse: "Delay" },
        analysis: { risks: missingCost === null ? [] : [{ id: "H", signal: "Shortage", source: "Ledger", cost: missingCost,
          loss: [2, 10, 24], probabilityBps: [100, 500, 1000] }], costsOfInaction: [12, 26, 48], options: [
          { jobs: ["SAFE"], cover: null, expected: [5, 7, 9] }, { jobs: ["OTHER"], cover: null, expected: [10, 16, 24] },
          { jobs: [], cover: "F", expected: [-2, -6, -18] }, { jobs: [], cover: "G", expected: [-4, -7, -9] },
          { jobs: [], cover: null, expected: [-2, -10, -24] },
        ] }, evidence: { checks: [], options: [
          { pick: 0, spareCash: 12, plan: { jobs: ["SAFE"], cover: null } },
          { pick: 1, spareCash: 9, plan: { jobs: ["OTHER"], cover: null } },
          { pick: 2, spareCash: 16, plan: { jobs: [], cover: "F" } },
          { pick: 3, spareCash: 18, plan: { jobs: [], cover: "G" } },
          { pick: 4, spareCash: 20, plan: { jobs: [], cover: null } }] }, forecasts: [], advice: [],
      } } });
    flushSync(() => root.render(createElement(KenCycle, {
      group: { id: "team" } as Group, threadId: "report", closed: false,
    })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.textContent).toContain("Verified ledger"));
    const table = node.querySelector("table")!;
    expect(table.textContent).toContain("Maximum expected gain over inaction122648");
    if (pick === null) expect(table.textContent).not.toContain("Ken −");
    else {
      expect(table.textContent).toContain("Ken − (No action)+7+17+33");
      const op = table.querySelector('th > bdi[dir="ltr"]')!;
      expect(op.textContent).toBe("Ken − (No action)");
      expect(op.querySelector("bdi")?.textContent).toBe("No action");
      if (comparable) expect(table.textContent).toContain("Ken − (No new orders)+7No action+13F+18G");
      else expect(table.textContent).not.toContain("Ken − (No new orders)");
    }
  } finally {
    root.unmount();
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it("traces independent proposals to Ken without carrying the statement across tasks", async () => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const render = (threadId: string) => flushSync(() => root.render(createElement(KenCycle, {
    group: { id: "team" } as Group, threadId, closed: false,
  })));
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockResolvedValue({ seats: [], schedule: { key: "one", state: "waiting", count: 1, ratings: [],
      config: { unit: "CAD", warning: 5 }, members: [], due: Date.now(), last: {
        asOf: Date.now(), source: "Private ledger", headroom: 20, accounts: { warning: "Matched" },
        operations: { constraint: "One slot" }, decision: { pick: 1, basis: "Verified", next: "Check", reverse: "Delay" },
        analysis: { risks: [], costsOfInaction: [0.003, 0.0001, 0], options: [
          { jobs: ["ORDER"], cover: null, expected: [5, 7, 9] }, { jobs: ["SAFE"], cover: null, expected: [5.003, 6.999999, 9] },
          { jobs: [], cover: null, expected: [-2, -10, -24] }, { jobs: [], cover: "F", expected: [-4, -6, -9] },
        ] }, evidence: { checks: [], options: [
          { pick: 0, spareCash: 9, plan: { jobs: ["ORDER"], cover: null } },
          { pick: 1, spareCash: 19, plan: { jobs: ["SAFE"], cover: null } },
          { pick: 2, spareCash: 20, plan: { jobs: [], cover: null } },
          { pick: 3, spareCash: 15, plan: { jobs: [], cover: "F" } }] }, forecasts: [{ id: "a", model: "Expert" }],
        advice: [{ id: "a", pick: 0, reason: "Margin", critique: { pick: 1, reason: "Liquidity" } }],
        change: { from: 0, to: 1, expectedDelta: [0.003, -0.000001, 0], cashDelta: 10 },
      } } });
    render("task-one");
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.textContent).toContain("Private ledger"));
    expect(node.textContent).toMatch(/Expert.*ORDER.*Margin.*SAFE.*Liquidity.*Operations · ORDER.*Ken · SAFE/);
    expect(node.textContent).toMatch(/Expected net change.*\+0\.003 CAD.*-0\.000001 CAD.*0 CAD/);
    expect(node.textContent).not.toContain("Accounting and operations · ORDER");
    expect(node.querySelector("table")?.textContent).toContain("Maximum expected gain over inaction0.0030.00010");
    const comparison = node.querySelector("table")!;
    expect(comparison.textContent).toContain("Ken − (No action)+7.003+16.999999+33");
    expect(comparison.textContent).toContain("Ken − (No new orders)+7.003No action+12.999999F+18F");
    const lookup = node.querySelector('table[aria-label="Details"]')!;
    expect(lookup.closest("details")?.open).toBe(false);
    expect(node.textContent?.match(/Financial comparison only/g)).toHaveLength(1);
    expect([...lookup.querySelectorAll('th[scope="row"]')].map(th => th.textContent)).toEqual([
      "#0 · ORDER", "#1 · SAFE · Ken", "#2 · No action", "#3 · Risk control · F",
    ]);
    expect(JSON.parse(node.querySelector("pre")!.textContent!)).toMatchObject({ unit: "CAD", statement: null });
    render("task-two");
    expect(node.textContent).not.toContain("Private ledger");
    expect(node.querySelector("details")!.open).toBe(false);
    expect(save.mock.calls.every(call => call[1]?.method !== "POST")).toBe(true);
  } finally {
    root.unmount();
    node.remove();
    vi.unstubAllGlobals();
    save.mockReset();
  }
});

it.each(["confirm", "cancel", "reject", "switch", "refresh", "restart"])("keeps statement clearance local to the selected file and task on %s", async action => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const timers = vi.spyOn(globalThis, "setInterval");
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockClear();
    save.mockResolvedValue({ seats: [], schedule: {
      key: "owner", revision: 7, state: "waiting", pending: false, due: Date.now() - 1000,
      ratings: [], count: 0, config: { goal: "Liquidity", warning: 5, unit: "USD" },
    } });
    const render = (threadId: string) => flushSync(() => root.render(createElement(KenCycle, {
      group: { id: "team" } as Group, threadId, closed: false,
    })));
    render("job");
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.querySelector("input[type=file]")).not.toBeNull());
    const input = node.querySelector<HTMLInputElement>("input[type=file]")!;
    const data = { source: "Ledger 42", asOf: Date.now(), context: "Check delivery", unit: "USD ",
      offers: [{ eligible: true, id: "A", cost: 11, signal: { unexpected: true } }, { eligible: false, id: "SKIP", cost: 1 }],
      risks: [{ id: "A", signal: "Cold room", cost: 5 }] };
    Object.defineProperty(input, "files", { value: [new File([JSON.stringify(data)], "statement.json")] });
    flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(() => expect(node.textContent).toContain("Check delivery"));
    const boxes = [...node.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    const button = (name: string) => [...node.querySelectorAll("button")].find(b => b.textContent === name)!;
    const posts = () => save.mock.calls.filter(call => call[1]?.method === "POST");
    expect(posts()).toHaveLength(0);
    expect(boxes).toHaveLength(2);
    expect(boxes.every(b => !b.checked)).toBe(true);
    expect(button("Confirm").disabled).toBe(true);
    expect(document.activeElement?.textContent).toContain("Ledger 42");
    flushSync(() => boxes[1]!.click());
    expect(button("Confirm").disabled).toBe(false);
    if (action === "switch") render("other");
    else if (action === "cancel") flushSync(() => button("Cancel").click());
    else if (action === "restart") {
      const refresh = timers.mock.calls.findLast(([, ms]) => ms === 15000)?.[0];
      if (typeof refresh !== "function") throw new Error("No refresh interval");
      save.mockResolvedValueOnce({ seats: [], schedule: { key: "owner", revision: 8, state: "paused",
        pending: true, selectionRequired: true, config: { goal: "Liquidity", unit: "USD" } } });
      await refresh();
      await vi.waitFor(() => expect(boxes[1]!.isConnected).toBe(false));
      expect(node.querySelector('[data-review-file="statement"]')).not.toBeNull();
    } else if (action === "refresh") {
      boxes[1]!.focus();
      const refresh = timers.mock.calls.findLast(([, ms]) => ms === 15000)?.[0];
      save.mockRejectedValueOnce(new Error("Background read failed"));
      if (typeof refresh !== "function") throw new Error("No refresh interval");
      refresh();
      await vi.waitFor(() => expect(node.querySelector('[role="status"]')).not.toBeNull());
      const warning = node.querySelector('[role="status"]')!;
      expect(node.querySelectorAll('[role="status"]')).toHaveLength(1);
      expect(warning.parentElement).toBe(button("Confirm").parentElement!.parentElement);
      expect(document.activeElement).toBe(boxes[1]);
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      save.mockImplementationOnce(async () => { await pending; return { seats: [] }; });
      save.mockImplementationOnce(async () => { await pending; throw new Error("Old failure"); });
      const late = [refresh(), refresh()];
      await refresh();
      await vi.waitFor(() => expect(node.querySelector('[role="status"]')).toBeNull());
      release();
      await Promise.all(late);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(node.querySelector('[role="status"]')).toBeNull();
      expect(node.textContent).toContain("Check delivery");
      expect(document.activeElement).toBe(boxes[1]);
      expect(boxes[1]!.checked).toBe(true);
      flushSync(() => button("Cancel").click());
    } else if (action === "reject") {
      save.mockRejectedValueOnce(new Error("Statement rejected"));
      flushSync(() => button("Confirm").click());
      await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("alert"));
      expect(boxes[1]!.checked).toBe(true);
      const outerEscape = vi.fn();
      review.addEventListener("keydown", outerEscape);
      flushSync(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(outerEscape).not.toHaveBeenCalled();
    } else {
      flushSync(() => button("Confirm").click());
      await vi.waitFor(() => expect(posts()).toHaveLength(1));
      expect(JSON.parse(posts()[0]![1].body)).toEqual({ key: "owner", revision: 7, action: "statement", data,
        reviewScope: { asOf: data.asOf, source: data.source, offers: [], covers: ["A"] } });
    }
    await vi.waitFor(() => expect(node.textContent).not.toContain("Check delivery"));
    expect(posts()).toHaveLength(action === "confirm" || action === "reject" ? 1 : 0);
    if (action === "cancel" || action === "reject") {
      expect(document.activeElement).toBe(node.querySelector("input[type=file]"));
      expect(node.querySelector('[role="alert"]')).toBeNull();
    }
  } finally {
    timers.mockRestore();
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["positional", "no projections"])("keeps historical totals and scores in closed tasks (%s)", async kind => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockClear();
    const asOf = Date.UTC(2025, 3, 1);
    save.mockResolvedValue({ seats: [], closed: true, schedule: {
      state: "paused", key: "archive", revision: 2, due: asOf, count: 2,
      ratings: [{ id: "audit", scores: [{ score: 88, samples: 3 }, { score: null, samples: 0 }, { score: null, samples: 0 }] }],
      members: [{ id: "audit", model: "Auditor" }], config: { unit: "EUR", warning: 4 }, last: {
        asOf, source: "Archived ledger", headroom: 23, forecasts: [],
        evidence: { checks: [], options: kind === "positional" ?
          [{ pick: 0, spareCash: 910 }, { pick: 1, spareCash: 923 }] : undefined },
        analysis: { risks: [], costsOfInaction: [4, 8, 12], options: [
          { jobs: ["RETIRED"], cover: null, expected: [4, 8, 12] },
          { jobs: [], cover: null, expected: [0, 0, 0] }] },
        operations: { pick: 0, constraint: "OLD_DUTY" }, accounts: { warning: "" }, advice: [],
        decision: { pick: 0, next: "OLD_ADVICE", basis: "", reverse: "" },
      },
    } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "archive", closed: true })));
    const panel = node.querySelector("details")!;
    flushSync(() => { panel.open = true; panel.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(panel.textContent).toContain("Archived ledger"));
    expect(panel.textContent).toContain("2025");
    expect(panel.textContent).toContain("23 EUR");
    expect(panel.textContent).toContain("Plan details are hidden");
    expect(panel.textContent).toContain("Auditor");
    expect(panel.textContent).toContain("88 (3)");
    expect(panel.textContent).not.toMatch(/RETIRED|OLD_DUTY|OLD_ADVICE|910 EUR|923 EUR/);
    expect(panel.querySelector("input[type=file]")).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  } finally {
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["valid", "missing", "signal", "source", "orphan", "excluded", "shifted", "duplicated", "decision",
  "operations", "critique", "without cash evidence", "switch", "opportunity", "scenario", "unbound", "legacy cash", "orphaned delay"])("renders limited recommendations only from an intact cleared table (%s)", async variant => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    const bypass = "Also buy WITHHELD";
    save.mockResolvedValue({ seats: [], schedule: {
      state: "waiting", key: "limited", revision: 4, due: Date.now(), count: 1, ratings: [], members: [],
      config: { warning: 1, unit: "USD" }, last: {
        asOf: Date.now(), structured: variant === "orphaned delay" ? undefined : variant !== "legacy cash", source: "Test ledger", headroom: 25, forecasts: [],
        evidence: { checks: [], options: variant === "without cash evidence" || variant === "orphaned delay" ? undefined :
          [{ pick: 0, spareCash: 10, plan: variant === "unbound" || variant === "legacy cash" ? undefined :
              { jobs: ["SAFE"], cover: "G" } },
            { pick: variant === "duplicated" ? 0 : 1, spareCash: 12, plan: { jobs: [], cover: "G" } },
            { pick: 2, spareCash: 25, plan: { jobs: [], cover: null } }],
          combined: variant === "scenario" ? [{ ids: ["G"], days: 30, byPick: [4, 6] }] : undefined },
        delay: variant === "switch" || variant === "opportunity" || variant === "orphaned delay" ? { spareCash: 5, warning: 2,
          switches: [{ days: [30], pick: variant === "switch" ? 3 : 1, spareCash: 3, netDelta: 1,
            opportunity: { pick: variant === "opportunity" ? -1 : 0, cost: 2 } }] } : undefined,
        operations: { pick: variant === "operations" ? 0.5 : 0, constraint: bypass }, accounts: { warning: bypass },
        decision: { pick: variant === "decision" ? 3 : 0, next: bypass, basis: bypass, reverse: bypass },
        advice: [{ id: "board", pick: 0, reason: bypass, critique: { pick: variant === "critique" ? -1 : 1, reason: bypass } }],
        analysis: { costsOfInaction: [9, 9, 9], risks: variant === "missing" ? null : [
          { id: "M", signal: variant === "signal" ? {} : "Delay", source: variant === "source" ? {} : "Log",
            reviewExcluded: true, cost: 3, loss: [1, 1, 1], probabilityBps: [100, 100, 100] },
          { id: variant === "orphan" ? "OTHER" : "G", signal: "Supply", source: "Week", reviewExcluded: variant === "excluded",
            cost: 1, loss: [2, 2, 2], probabilityBps: [200, 200, 200] },
        ],
          options: [{ jobs: ["SAFE"], cover: "G", expected: [7, 7, 7] }, { jobs: [], cover: "G", expected: [-2, -2, -2] },
            { jobs: [], cover: null, expected: [-3, -3, -3] }].slice(variant === "shifted" ? 1 : 0) },
      },
    } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "job", closed: false })));
    const panel = node.querySelector("details")!;
    flushSync(() => { panel.open = true; panel.dispatchEvent(new Event("toggle")); });
    if (variant !== "valid") {
      await vi.waitFor(() => expect(node.querySelector('[role="alert"]')).not.toBeNull());
      expect(node.textContent).not.toContain("Check first · SAFE");
      expect(node.textContent).not.toContain("WITHHELD");
      return;
    }
    await vi.waitFor(() => expect(node.textContent).toContain("Check first · SAFE"));
    expect(node.textContent).not.toContain("WITHHELD");
    const comparison = node.querySelector('p > bdi[dir="ltr"]')!;
    expect(comparison.textContent).toBe("Ken − (No action)");
    expect(comparison.querySelector("bdi")?.textContent).toBe("No action");
    expect(node.textContent).toContain("Ken − (No new orders)");
  } finally {
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
