// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { MyWorkItem } from "@/lib/team-work-queue";
import { pickOption } from "@/testing/select";
import { MyWorkList } from "./MyWorkList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (key: string, reason: MyWorkItem["reason"], department: string): MyWorkItem => ({
  key, reason, title: `Fabrikam renewal: 3-year pricing for the whole account ${key}`, ownerLabel: "Sales floor", department,
  entry: { kind: "group", groupId: "g1", groupName: "Sales floor", groupThreadId: key, task: { threadId: key, title: key, createdAt: 1, queued: false } },
  updatedAt: 0, preview: "Send the renewal quote",
});
let root: Root;
const onDepartmentChange = vi.fn();
const onOpen = vi.fn();
const onSettings = vi.fn();
const previousBridge = window.ogb;
const renderList = (departmentFilter = "all") => act(async () => {
  root.render(createElement(MyWorkList, {
    items: [item("t1", "approval", "Sales"), item("t2", "mention", "Support")], faces: [], now: 0,
    departments: ["Sales", "Support"], departmentFilter, onDepartmentChange, onOpen, onSettings,
  }));
});

beforeEach(async () => {
  setLocale("en");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await renderList();
});
afterEach(async () => {
  await act(async () => root.unmount());
  window.ogb = previousBridge;
  onOpen.mockClear();
  onSettings.mockClear();
  document.body.innerHTML = "";
});

const target = '["group","g1","t1"]';
const companies: { id: string; name: string; paused?: boolean }[] = Array.from({ length: 10 }, (_, i) => ({ id: "aabbccdd" + i + "a", name: "Acme" }));
const snapshot = { companies, links: [{ target, companyId: companies[0]!.id }], revision: 12, scopeRevision: 1 };
const companyFilter = "[data-my-work-company-filter]";
const menuTrigger = '[data-my-work-item="t1"] [aria-haspopup="menu"]';
const click = (selector: string) => act(async () => document.querySelector<HTMLElement>(selector)!.click());

function workspace() {
  let changed = () => {};
  const stop = vi.fn();
  const bridge = {
    list: vi.fn<() => Promise<typeof snapshot | null>>().mockResolvedValue(snapshot),
    assign: vi.fn(async (_target: string, _ids: string | readonly string[] | null, _revision: number) => true),
    onChanged: (callback: () => void) => { changed = callback; return stop; },
  };
  window.ogb = { businessWork: bridge } as never;
  return { ...bridge, stop, notify: () => act(async () => changed()) };
}

it("links an exact thread, distinguishes ten same-name companies and removes a link without opening chat", async () => {
  const bridge = workspace();
  bridge.list.mockResolvedValueOnce({ ...snapshot, links: [], revision: 11 });
  await renderList();
  expect(document.querySelector(companyFilter)).toBeNull();
  await click(menuTrigger);
  const labels = [...document.querySelectorAll('[role="menuitemcheckbox"]')].map(row => row.textContent);
  expect(new Set(labels).size).toBe(10);
  await click('[data-menu-key="aabbccdd0a"]');
  expect(bridge.assign).toHaveBeenCalledWith(target, "aabbccdd0a", 11);
  expect(document.querySelector('[data-my-work-item="t1"]')?.textContent).toContain("Acme · aabbccdd0");
  expect(document.querySelector('[data-my-work-item="t2"]')?.textContent).not.toContain("Acme");
  await click(menuTrigger);
  bridge.list.mockResolvedValueOnce({ ...snapshot, links: [], revision: 13 });
  await click('[data-menu-key="unlink"]');
  expect(bridge.assign).toHaveBeenLastCalledWith(target, null, 12);
  expect(document.querySelector(companyFilter)).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});

it("keeps each company on a shared thread, filters by either and removes only the selected link", async () => {
  const bridge = workspace();
  const first = companies[0]!.id, second = companies[1]!.id;
  const both = { ...snapshot, links: [...snapshot.links, { target, companyId: second }], revision: 13 };
  const row = () => document.querySelector('[data-my-work-item="t1"]');
  await renderList();
  bridge.list.mockResolvedValue(both);
  await click(menuTrigger);
  await click('[data-menu-key="aabbccdd1a"]');
  expect(bridge.assign).toHaveBeenCalledWith(target, [first, second], 12);
  expect(row()?.textContent).toContain("Acme · aabbccdd0 · Acme · aabbccdd1");
  for (const company of [first, second]) {
    await pickOption(companyFilter, company);
    expect(row()).not.toBeNull();
    expect(document.querySelector('[data-my-work-item="t2"]')).toBeNull();
  }
  await click(menuTrigger);
  const checked = '[role="menuitemcheckbox"][aria-checked="true"]';
  expect(document.querySelectorAll(checked)).toHaveLength(2);
  bridge.list.mockResolvedValue({ ...snapshot, links: [{ target, companyId: second }], revision: 14 });
  await click('[data-menu-key="aabbccdd0a"]');
  expect(bridge.assign).toHaveBeenLastCalledWith(target, second, 13);
  expect(row()?.textContent).not.toContain("aabbccdd0");
  expect(row()?.textContent).toContain("aabbccdd1");
  expect(onOpen).not.toHaveBeenCalled();
});

it("allows unlinking paused companies and skips disabled choices from the keyboard", async () => {
  const bridge = workspace();
  bridge.list.mockResolvedValue({ ...snapshot, companies: companies.map((row,i) => ({ ...row, paused: i < 2 })) });
  await renderList();
  const trigger = document.querySelector<HTMLButtonElement>(menuTrigger)!;
  const key = (element: Element, key: string) => act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  trigger.focus();
  await key(trigger, "ArrowDown");
  const first = document.querySelector<HTMLButtonElement>('[data-menu-key="aabbccdd0a"]')!;
  expect(first.textContent).toContain("Paused");
  expect(first.disabled).toBe(false);
  expect(document.activeElement).toBe(first);
  expect(document.querySelector<HTMLButtonElement>('[data-menu-key="aabbccdd1a"]')!.disabled).toBe(true);
  await key(first, "ArrowDown");
  expect(document.activeElement?.getAttribute("data-menu-key")).toBe("aabbccdd2a");
  await key(document.activeElement!, "Escape");
  expect(document.activeElement).toBe(trigger);
  expect(bridge.assign).not.toHaveBeenCalled();
});

it("combines company and department filters and retains independent work", async () => {
  workspace();
  await renderList();
  await pickOption(companyFilter, "aabbccdd0a");
  expect(document.querySelector('[data-my-work-item="t1"]')).not.toBeNull();
  expect(document.querySelector('[data-my-work-item="t2"]')).toBeNull();
  await renderList("Support");
  expect(document.querySelector("[data-my-work-empty]")?.textContent).toBe("No results");
  await pickOption(companyFilter, "none");
  expect(document.querySelector('[data-my-work-item="t2"]')).not.toBeNull();
});

it("keeps a selected company on link changes but forgets it after switching scope", async () => {
  const bridge = workspace();
  await renderList();
  await pickOption(companyFilter, "aabbccdd0a");
  const row = () => document.querySelector('[data-my-work-item="t2"]');
  expect(row()).toBeNull();
  bridge.list.mockResolvedValueOnce({ ...snapshot, revision: 13 });
  await bridge.notify();
  expect(row()).toBeNull();
  bridge.list.mockResolvedValueOnce({ ...snapshot, revision: 14, scopeRevision: 2 });
  await bridge.notify();
  expect(row()).not.toBeNull();
});

it("forgets labels and open menus immediately on lock and ignores late responses from the last workspace", async () => {
  const bridge = workspace();
  await renderList();
  await click(menuTrigger);
  const old = Promise.withResolvers<typeof snapshot>();
  bridge.list.mockReturnValueOnce(old.promise).mockResolvedValue(null);
  await bridge.notify();
  expect(document.body.textContent).not.toContain("Acme");
  expect(document.querySelector(menuTrigger)).toBeNull();
  await bridge.notify();
  await act(async () => old.resolve(snapshot));
  expect(document.querySelector(companyFilter)).toBeNull();
  expect(document.querySelector(menuTrigger)).toBeNull();
  expect(document.querySelectorAll("[data-my-work-item]")).toHaveLength(2);
  window.ogb = undefined;
  await renderList();
  expect(bridge.stop).toHaveBeenCalledOnce();
});

it("links locked work to Settings without opening the company vault or showing private names", async () => {
  const bridge = workspace();
  const unlock = vi.fn(async () => {});
  window.ogb!.openLocalCompany = unlock;
  await renderList();
  expect(document.querySelector("[data-work-settings]")).toBeNull();
  bridge.list.mockResolvedValue(null);
  await bridge.notify();
  expect(document.body.textContent).not.toContain("Acme");
  await click("[data-work-settings]");
  expect(onSettings).toHaveBeenCalledOnce();
  expect(unlock).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
  bridge.list.mockResolvedValue(snapshot);
  await bridge.notify();
  expect(document.querySelector("[data-work-settings]")).toBeNull();
});

it("reconciles a rejected write without optimistic relabeling or retries", async () => {
  const bridge = workspace();
  bridge.assign.mockResolvedValueOnce(false);
  await renderList();
  await click(menuTrigger);
  await click('[data-menu-key="aabbccdd1a"]');
  expect(bridge.assign).toHaveBeenCalledOnce();
  expect(document.querySelector('[data-my-work-item="t1"]')?.textContent).toContain("Acme · aabbccdd0");
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
});

it("ignores a pending assignment after the workspace changes, even when the same thread id exists", async () => {
  const bridge = workspace();
  const write = Promise.withResolvers<boolean>();
  bridge.assign.mockReturnValueOnce(write.promise);
  await renderList();
  await click(menuTrigger);
  await click('[data-menu-key="aabbccdd1a"]');
  expect(bridge.assign).toHaveBeenCalledOnce();
  bridge.list.mockResolvedValueOnce({
    companies: [{ id: "other", name: "Orchid" }], links: [{ target, companyId: "other" }], revision: 20, scopeRevision: 2,
  });
  await bridge.notify();
  await act(async () => write.resolve(false));
  expect(document.body.textContent).toContain("Orchid");
  expect(document.body.textContent).not.toContain("Acme");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(bridge.list).toHaveBeenCalledTimes(2);
});

it("does not read the local vault from a remote client", async () => {
  const bridge = workspace();
  window.ogb = { ...window.ogb, remoteClient: { active: true } } as never;
  await renderList();
  expect(bridge.list).not.toHaveBeenCalled();
  expect(document.querySelector(menuTrigger)).toBeNull();
});

it("keeps each row to its lines, the reason and where it is on one line that truncates, with no chips", () => {
  const row = document.querySelector<HTMLElement>('[data-my-work-item="t1"]')!;
  const meta = row.querySelector<HTMLElement>("[data-my-work-item-dept]")!;
  expect(meta.textContent).toBe("Sales floor · Sales");
  expect(meta.className).toContain("truncate");
  expect(meta.parentElement!.className).not.toContain("flex-wrap");
  expect(row.querySelector("[data-my-work-item-reason]")?.textContent).toBe("Needs your answer");
  expect(row.querySelector(".rounded-full.px-2")).toBeNull();
});

it("filters by department with the Inbox's own dropdown, not a row of pills", async () => {
  expect(document.querySelector("[data-my-work-dept]")).toBeNull();
  const filter = document.querySelector<HTMLElement>("[data-my-work-dept-filter]");
  expect(filter).not.toBeNull();
});
