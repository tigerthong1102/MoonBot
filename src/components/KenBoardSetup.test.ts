// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Action, Group } from "@/state/store";
import { initialBoardSeats, KenBoardSetup } from "./KenBoardSetup";

const baseGroup = {
  id: "group", threadId: "one", defaultResponder: { kind: "auto" as const },
  bulletin: "", createdAt: 1, unread: false, messages: [],
};
const roster = [
  ["finance", "Claude", "anthropic/claude-opus"],
  ["sales", "GPT", "gpt-5"],
  ["research", "Grok", "grok-3"],
  ["product", "Gemini", "gemini-pro"],
  ["ops", "DeepSeek", "deepseek-reasoner"],
  ["legal", "Qwen", "qwen3"],
  ["chair", "Ken", "gpt-5.1"],
] as const;
const bots: Array<{ id: string; name: string; councilRole: (typeof roster)[number][1]; title: string; modelSelection: { model: string } }> = roster.map(([id, councilRole, model]) => ({
  id, councilRole, modelSelection: { model }, name: id === "chair" ? "Ken" : id, title: "",
}));
const members = bots.map(bot => bot.id);
const dispatch = vi.hoisted(() => vi.fn<(action: Action) => void>());
const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", () => ({ api }));
vi.mock("./ModelPicker", () => ({ ModelPicker: ({ bot }: { bot: { name: string } }) => createElement("span", null, "Model for " + bot.name) }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: () => bots,
  useStoreDispatch: () => dispatch,
}));

it("keeps the chair even when last and suggests two current advisors before inviting outsiders", () => {
  for (const count of [4, 5, 6]) {
    const order = [...members.slice(0, count).reverse(), "chair"];
    expect(initialBoardSeats(bots, order)).toEqual([...order.slice(0, 2), "chair"]);
  }
  expect(initialBoardSeats(bots, ["ops", "chair"])).toEqual(["ops", "chair", "finance"]);
});

it("excludes aliases of the chair model and does not replace explicit seats on reopen", () => {
  const alias = { ...bots[1]!, id: "alias", modelSelection: { model: "openai/GPT-5.1" } };
  const other = { ...bots[1]!, id: "other", modelSelection: { model: "gpt-5-mini" } };
  const expanded = [alias, other, ...bots];
  const ids = [alias.id, other.id, ...members];
  expect(initialBoardSeats(expanded, ids)).toEqual(["other", "finance", "chair"]);
  const saved = ["chair", "sales", "other", "ops"];
  expect(initialBoardSeats(expanded, ids, undefined, saved)).toEqual(saved);
  expect(initialBoardSeats(bots, ids, undefined, saved)).toEqual(saved);
  expect(initialBoardSeats(expanded, members, undefined, saved)).toEqual(["chair", "sales", "ops"]);
  expect(initialBoardSeats(expanded, ids, undefined, saved.slice(0, 3))).toEqual(saved.slice(0, 3));
});

it("requires explicit removal of unavailable seats and hides duty entry on older hosts", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    const saved = ["chair", "finance", "sales", "missing"];
    const group: Group = { ...baseGroup, name: "Delivery", memberIds: saved, kenBoardIds: saved };
    flushSync(() => root.render(createElement(KenBoardSetup, { group, close() {} })));
    expect(document.querySelectorAll('dialog input[type="text"]')).toHaveLength(0);
    const save = document.querySelector<HTMLButtonElement>("dialog .ui-button-primary")!;
    expect(save.disabled).toBe(true);
    flushSync(() => document.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!.click());
    expect(save.disabled).toBe(false);
    expect(api).not.toHaveBeenCalled();
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});

it("opens a large board ready to save, allows every distinct advisor and sends no request on selection", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    const group: Group = { ...baseGroup, name: "Production", memberIds: members, kenBoardTasks: {} };
    flushSync(() => root.render(createElement(KenBoardSetup, { group, close() {} })));
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>("dialog input[type=checkbox]"));
    const checked = () => boxes.filter(box => box.checked).length;
    const save = document.querySelector<HTMLButtonElement>("dialog .ui-button-primary");
    expect(checked()).toBe(3);
    expect(save?.disabled).toBe(false);
    expect(boxes.at(-1)?.closest("label")?.querySelector("small")?.textContent).toBe("gpt-5.1");
    flushSync(() => boxes[2]!.click());
    expect(checked()).toBe(4);
    expect(save?.disabled).toBe(false);
    for (const box of boxes.slice(3, -1)) flushSync(() => box.click());
    expect(checked()).toBe(7);
    expect(document.querySelector("dialog")?.textContent).toContain("13 AI calls");
    expect(document.querySelectorAll('dialog input[type="text"]')).toHaveLength(6);
    expect(api).not.toHaveBeenCalled();
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});

it("creates an adviser in place and waits for model acknowledgement before saving a scoped task", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const fields = () => [...document.querySelectorAll<HTMLInputElement>("dialog input[type=text]")];
  const close = vi.fn();
  const seats = ["chair", "finance", "sales"];
  const group: Group = { ...baseGroup, name: "One", memberIds: seats, kenBoardIds: seats, kenBoardTasks: { sales: "Check retention" } };
  const render = () => root.render(createElement(KenBoardSetup, { group, close }));
  const click = (selector: string) => flushSync(() => document.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    flushSync(render);
    click('dialog button[aria-label="New bot"]');
    expect(document.querySelector("dialog .ui-button-primary")?.textContent).toBe("Create bot");
    expect(document.querySelector('dialog button[aria-label="New bot"]')).toBeNull();
    expect(fields()[0]?.getAttribute("dir")).toBe("auto");
    expect(document.querySelectorAll("dialog .ui-button")).toHaveLength(2);
    flushSync(() => document.querySelector("dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(close).not.toHaveBeenCalled();
    expect(fields().map(f => f.value)).toEqual(["", "Check retention"]);
    click('dialog button[aria-label="New bot"]');
    const field = fields()[0]!;
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "Check liquidity");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    flushSync(() => [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find(b => b.textContent === "Create bot")!.click());
    const create = dispatch.mock.calls.at(-1)![0];
    expect(create).toMatchObject({ type: "newBot", preserveSelection: true, councilAdvisor: true });
    if (create.type !== "newBot") throw new Error("Did not ask to create the advisor");
    const bot = { ...bots[1]!, id: "controller", name: "Controller", modelSelection: { model: "gpt-controller" } };
    bots.push(bot as typeof bots[number]);
    flushSync(() => {
      create.onCreated!(bot as unknown as Parameters<NonNullable<typeof create.onCreated>>[0]);
      render();
    });
    expect(fields().map(f => f.value)).toEqual(["", "Check retention", "Check liquidity"]);
    expect(document.querySelector("dialog")?.textContent).toContain("7 AI calls");
    expect(api).not.toHaveBeenCalled();
    const ids = [...seats, bot.id];
    const duties = { sales: "Check retention", controller: "Check liquidity" };
    api.mockResolvedValueOnce({ group: { kenBoardState: "ready", kenBoardIds: ids, kenBoardTasks: duties } });
    click("dialog .ui-button-primary");
    const settle = dispatch.mock.calls.at(-1)![0];
    expect(api).not.toHaveBeenCalled();
    if (settle.type !== "settleBoard") throw new Error("Did not wait for models");
    settle.ready();
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith(true));
    expect(JSON.parse(api.mock.calls[0]![1].body)).toMatchObject({ kenBoardIds: ids, expectedKenBoardIds: seats,
      kenBoardTasks: duties, expectedKenBoardTasks: group.kenBoardTasks });
  } finally {
    if (bots.at(-1)?.name === "Controller") bots.pop();
    flushSync(() => root.unmount());
    host.remove();
    dispatch.mockReset();
    api.mockReset();
  }
});
