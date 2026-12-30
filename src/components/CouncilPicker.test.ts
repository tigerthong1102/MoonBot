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
        evidence: { checks: [], options: [{ pick: 0, spareCash: 10, fundingGap: 60 }] },
        analysis: { options: [{ jobs: ["A"], expected: [1, 2, 3] }, { jobs: ["SAFE"], expected: [-6, -5, -4] },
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
    await vi.waitFor(() => expect(node.querySelector("p bdi")?.textContent).toBe(new Date(opens).toLocaleString(intlLocale())));
    expect(node.querySelector("input[type=file]")).toBeNull();
  } finally {
    flushSync(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["statement", "correct"])("allows a paused owner to choose %s without starting a paid review", async action => {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    vi.stubGlobal("ogb", { platform: "darwin" });
    save.mockClear();
    save.mockResolvedValue({ seats: [], schedule: {
      key: "paused", revision: 7, state: "paused", pending: false, due: Date.now() + 12 * 3_600_000,
      ratings: [], count: 1, config: { goal: "Continuity", warning: 20, unit: "USD" },
      last: { asOf: Date.now(), headroom: 90, accounts: {}, operations: {}, decision: { pick: 0 }, advice: [],
        evidence: { checks: [] },
        analysis: { options: [{ jobs: ["X"], cover: null, expected: [4, 5, 6] }], risks: [], costsOfInaction: [4, 5, 6] } },
    } });
    flushSync(() => root.render(createElement(KenCycle, { group: { id: "team" } as Group, threadId: "job", closed: false })));
    const review = node.querySelector("details")!;
    flushSync(() => { review.open = true; review.dispatchEvent(new Event("toggle")); });
    await vi.waitFor(() => expect(node.querySelectorAll("input[type=file]")).toHaveLength(3));
    const label = action === "statement" ? "Scheduled" : "Retry review";
    const input = [...node.querySelectorAll<HTMLInputElement>("input[type=file]")]
      .find(el => el.closest("label")?.textContent?.includes(label))!;
    expect(input.disabled).toBe(false);
    Object.defineProperty(input, "files", { value: [new File(['{"source":"new"}'], "statement.json")] });
    flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(input.disabled).toBe(true);
    expect(input.nextElementSibling?.classList.contains("peer-disabled:cursor-not-allowed")).toBe(true);
    expect(input.nextElementSibling?.classList.contains("peer-disabled:opacity-45")).toBe(true);
    const posts = () => save.mock.calls.filter(call => call[1]?.method === "POST");
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0]![1].body)).toEqual({ key: "paused", revision: 7, action, data: { source: "new" } });
    await vi.waitFor(() => expect(input.disabled).toBe(false));
  } finally {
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
        evidence: { combined: [{ ids: ["H7", "T"], days: 30, byPick: [34, -50], noAction: -210, withoutOrders: { cover: "H7", expected: -86 } }],
          checks: [{ id: "H7", days: 30, protect: 0, alternative: 1, cases: [
          { origin: "ledger", source: "Latest", trials: 100, affected: 80, net: 69, noAction: -160, withoutOrders: { cover: "H7", expected: -67 } },
        ] }] },
        analysis: { options: [{ jobs: ["Y"], cover: "H7", expected: [81, 73, 67] }, { jobs: ["X"], cover: null, expected: [124, 84, 54] }],
          risks: [{ id: "H7", loss: [20,60,90], exposure: [200,200,200], avoidedBps: 8000, probabilityBps: [1000,3000,4500] }],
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
    if (failure === "review") expect(node.textContent).toContain("incomplete or contains unsupported claims");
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
          { jobs: ["ORDER"], expected: [5, 7, 9] }, { jobs: ["SAFE"], expected: [5.003, 6.999999, 9] },
        ] }, evidence: { checks: [] }, forecasts: [{ id: "a", model: "Expert" }],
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
