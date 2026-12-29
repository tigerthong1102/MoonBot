// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxRow } from "../../../shared/inbox";
import { initialState, StoreContext } from "@/state/store";
import { TodayRequests } from "./TodayRequests";
import { needsYouFold } from "./needs-you-fold";
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => false }));
vi.mock("../../state/api", () => ({ api: vi.fn(async () => null) }));

let root: Root;
const dispatch = vi.fn(), onOpen = vi.fn();
const row = (id: string, approval = false): InboxRow => ({
  id, kind: "ask", tab: "needs-you", unread: true, at: Date.now(), from: { name: id, botId: id },
  origin: { botId: id, threadId: "thread-" + id, title: id, messageId: id }, text: "Review " + id,
  card: { title: "Review", subtitle: "Review " + id, options: ["One", "Two"], requestId: "request-" + id,
    ...(approval ? { requestType: "permission", tool: "Read" } : { requestType: "question" }) },
});
const render = async (rows: InboxRow[], now = Date.now()) => act(async () => {
  root.render(createElement(StoreContext.Provider,
    { value: { state: initialState, dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() } as never },
    createElement(TodayRequests, { waiting: rows, view: { botId: null, threadId: null, rows, anchor: null }, now, needs: [], onOpen })));
});
const click = (selector: string) => act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  dispatch.mockClear();
  onOpen.mockClear();
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("orders approvals first, keeps focus and never hides a lone overflow item", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ key: String(i), approval: i >= 7 }));
  expect(needsYouFold(rows, { expanded: false, focusedKey: "6" }).visible).toEqual(["7","8","0","1","2","6"]);
  expect(needsYouFold(rows.slice(0, 6), { expanded: false, focusedKey: null }).hidden).toBe(0);
  expect(needsYouFold(rows, { expanded: false, focusedKey: null, showAll: true }).visible).toHaveLength(9);
  expect(needsYouFold(rows.map(r => ({ ...r, approval: true })), { expanded: false, focusedKey: null }).hidden).toBe(0);
});

it("answers just one bot, keeps another answer private and resets on replacement", async () => {
  const a = row("a"), b = row("b");
  await render([a,b]);
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "1" })); });
  expect(document.querySelector('[aria-checked="true"]')).toBeNull();
  await click('[data-today-answer="a"] [data-inbox-option="One"]');
  await click('[data-today-answer="b"] [data-inbox-option="Two"]');
  await click('[data-today-answer="b"] [data-inbox-send]');
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ requestId: "request-b", threadId: "thread-b", behavior: "answer", message: "Two" }));
  expect(document.querySelector('[data-today-answer="a"] [aria-checked="true"]')).toBeTruthy();
  await render([{ ...a, card: { ...a.card!, requestId: "replacement" } }]);
  expect(document.querySelector('[aria-checked="true"]')).toBeNull();
});

it("keeps each decision on its own request and unlocks only after failure", async () => {
  await render([row("q"), row("r", true), row("s", true)]);
  expect(document.querySelector("[data-inbox-row]")?.getAttribute("data-inbox-row")).toBe("r");
  const allow = '[data-today-answer="s"] [data-inbox-action="allow"]';
  await click(allow);
  expect(document.querySelector(allow)).toBeNull();
  await click('[data-today-answer="r"] [data-inbox-action="deny"]');
  const calls = dispatch.mock.calls.map(([a]) => a).filter(a => a.type === "decideRequest");
  expect(calls).toMatchObject([{ threadId: "thread-s", requestId: "request-s", behavior: "allow" }, { threadId: "thread-r", requestId: "request-r", behavior: "deny" }]);
  await act(async () => calls[0].onError());
  expect(document.querySelector(allow)).toBeTruthy();
  expect(document.querySelector('[data-today-answer="r"] [data-inbox-action="deny"]')).toBeNull();
});

it("reveals all requests offline, keeps approvals above seven questions and retires an expired decision", async () => {
  const items = Array.from({ length: 7 }, (_, i) => row(String(i)));
  const approval = row("priority", true);
  await render([...items, approval]);
  const visible = () => document.querySelectorAll('[role="listitem"]:not([hidden]) [data-inbox-row]').length;
  expect(visible()).toBe(5);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    await act(async () => { window.dispatchEvent(new Event("offline")); });
    expect(visible()).toBe(8);
    expect(document.querySelector('[role="list"][inert]')).toBeTruthy();
  } finally { online.mockRestore(); }
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(visible()).toBe(5);
  await render([{ ...approval, card: { ...approval.card!, expired: true } }]);
  expect(document.querySelector("[data-today-answer]")).toBeNull();
});

it("jumps to the oldest live approval without opening, granting or reordering anything", async () => {
  const now = Date.now();
  const approvals = Array.from({ length: 6 }, (_, i) => ({ ...row("agent-" + i, true), at: now - (i + 1) * 60000 }));
  const ignored = { ...row("closed", true), at: now - 900000, card: { ...row("closed", true).card!, expired: true } };
  const question = { ...row("question"), at: now - 950000 };
  const jump = "[data-oldest-approval]";
  await render([question, ...approvals.slice(0, 3)]);
  expect(document.querySelector(jump)).toBeNull();
  await render([ignored, question, ...approvals]);
  const foot = () => document.querySelector(jump)?.textContent;
  expect(foot()).toContain("agent-5");
  expect(foot()).toContain("6");
  const first = document.querySelector("[data-inbox-row]");
  const scroll = vi.fn();
  const target = document.querySelector<HTMLElement>('[data-inbox-row="agent-5"]')!.closest<HTMLElement>('[role="listitem"]')!;
  target.scrollIntoView = scroll;
  await click(jump);
  expect(scroll).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(target);
  expect(document.querySelector("[data-inbox-row]")).toBe(first);
  expect(dispatch).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
  await render([{ ...approvals[0], at: now }, ...approvals.slice(1, 5)], now - 29000);
  expect(foot()).toContain("5");
  expect(foot()).toContain("agent-4");
  await render(approvals.slice(0, -1));
  expect(foot()).toContain("agent-4");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    await act(async () => { window.dispatchEvent(new Event("offline")); });
    expect(document.querySelector(jump)).toBeNull();
  } finally { online.mockRestore(); }
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await render([...approvals].reverse());
  expect(document.querySelector(jump)).toBeNull();
});

it("does not grant an approval on a second mouse click at the jump location", async () => {
  const now = Date.now();
  await render(Array.from({ length: 5 }, (_, i) => ({ ...row(String(i), true), at: now - (i + 1) * 60000 })), now);
  const target = document.querySelector<HTMLElement>('[data-inbox-row="4"]')!.closest<HTMLElement>('[role="listitem"]')!;
  target.scrollIntoView = vi.fn();
  const allow = '[data-today-answer="2"] [data-inbox-action="allow"]';
  const pointer = (selector: string, type = "click", x = 38) => document.querySelector(selector)!.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 52, detail: 1 }));
  await act(async () => {
    pointer("[data-oldest-approval]");
    expect(pointer(allow, "mousedown")).toBe(false);
    expect(pointer(allow)).toBe(false);
    expect(document.activeElement).toBe(target);
    expect(pointer(allow, "mousedown", 80)).toBe(true);
  });
  expect(dispatch).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
  await click(allow);
  expect(dispatch.mock.calls.map(([a]) => a).filter(a => a.type === "decideRequest"))
    .toMatchObject([{ requestId: "request-2", behavior: "allow" }]);
});
