// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, vi, expect } from "vitest";
import { parsePins, arrangePins, moveBotPin } from "@/lib/mixed-pins";
import { reorderPinnedCircles } from "@/lib/pinned-circle-order";
import { userSectionId } from "@/lib/sidebar-layout";
import { useSidebarSections } from "./SidebarSections";
import { useMixedPins } from "./SidebarMixedPins";

const notify = vi.fn();
let root: Root;
function Sidebar({ scope, searching }: { scope: string; searching?: boolean }) {
  const pins = useMixedPins(scope, [{ id: "1", name: "Sales" }], [{ id: "1", name: "Launch" }], ["Billing"], notify, searching);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const sections = useSidebarSections({ sidebarRef, simple: false, rail: false, density: "comfortable", query: "", label: id => id });
  return createElement("div", { ref: sidebarRef },
    createElement("button", { id: "reveal", onClick: () => pins.revealFolder("Billing", sections) }),
    pins.folderMenu("Billing", vi.fn()), pins.roomMenu("1", vi.fn()),
    pins.render([userSectionId("Billing")], b => b.name, g => g.name, id => createElement("div", { key: id, "data-sidebar-section-id": id },
      createElement("div", { "data-section": "Billing" }, createElement("button", { id: "header", onClick: () => sections.toggle(id) })),
      !sections.collapsed(id) && createElement("p", null, id))));
}
const rows = () => [...document.querySelectorAll("[data-pin-row]")].map(r => r.getAttribute("data-pin-row"));
const click = (id: string) => act(async () => { document.querySelector<HTMLElement>('[data-mixed-pin="' + id + '"]')!.click(); });
const render = (scope: string) => act(async () => { root.render(createElement(Sidebar, { scope })); });
const move = (index: number) => act(async () => {
  document.querySelectorAll("[data-pin-row] > button")[index]!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, altKey: true, key: "ArrowUp" }));
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  localStorage.clear(); notify.mockClear();
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("keeps hidden slots and ignores malformed storage, stale releases and lost access", () => {
  expect(parsePins("null")).toBeNull();
  const pins = parsePins(JSON.stringify({ keys: ["bot:a","group:x","folder:F","group:x","group:g"] }))!;
  const { keys, listed } = arrangePins(pins, ["a"], ["g"], ["F"]);
  expect(listed).toEqual(["bot:a","folder:F","group:g"]);
  expect(moveBotPin(keys, listed, "group:g", 0)).toEqual(["group:g","group:x","bot:a","folder:F"]);
  expect(moveBotPin(keys, [...listed].reverse(), "group:g", 2)).toBe(keys);
  expect(reorderPinnedCircles(["a","hidden","b"], ["a","b"], "b","a","before")).toEqual(["b","hidden","a"]);
});

it("opens a shared folder when locally unpinned or hidden inside folded pins", async () => {
  await render("one");
  const press = (selector: string) => act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
  const reveal = async () => {
    await press("#reveal");
    await new Promise(requestAnimationFrame);
    expect(document.activeElement).toBe(document.querySelector("#header"));
    expect(document.querySelector("p")?.textContent).toBe(userSectionId("Billing"));
  };
  await press("#header");
  expect(document.querySelector("p")).toBeNull();
  await reveal();
  expect(rows()).toEqual([]);
  await click("folder:Billing");
  await press("#header");
  await press("[data-mixed-pins] > button");
  expect(document.querySelector("#header")).toBeNull();
  await reveal();
  expect(rows()).toEqual(["bot:1","folder:Billing"]);
});

it("moves across types, folds, persists per account, renders a folder once and guards Undo", async () => {
  await render("one");
  await click("group:1"); await click("folder:Billing");
  expect(rows()).toEqual(["bot:1","group:1","folder:Billing"]);
  expect(document.querySelectorAll("p")).toHaveLength(1);
  await move(2);
  expect(rows()).toEqual(["bot:1","folder:Billing","group:1"]);
  await act(async () => document.querySelector<HTMLElement>("[data-mixed-pins] > button")!.click());
  expect(rows()).toEqual([]);
  await render("two"); expect(document.querySelector("[data-mixed-pins]")).toBeNull();
  await render("one");
  await act(async () => document.querySelector<HTMLElement>("[data-mixed-pins] > button")!.click());
  await click("folder:Billing");
  const undo = notify.mock.calls.at(-1)![0].undo;
  await act(async () => undo());
  expect(rows()).toEqual(["bot:1","folder:Billing","group:1"]);
  await click("folder:Billing");
  const expired = notify.mock.calls.at(-1)![0].undo;
  await move(1);
  await act(async () => expired());
  expect(rows()).toEqual(["group:1","bot:1"]);
});

it("temporarily reveals folded rooms during search without changing the preference", async () => {
  await render("one");
  await click("group:1");
  await act(async () => document.querySelector<HTMLElement>("[data-mixed-pins] > button")!.click());
  expect(rows()).toEqual([]);
  const stored = localStorage.getItem("startupbot.pins.v1:one");
  await act(async () => root.render(createElement(Sidebar, { scope: "one", searching: true })));
  expect(rows()).toContain("group:1");
  await render("one");
  expect(rows()).toEqual([]);
  expect(localStorage.getItem("startupbot.pins.v1:one")).toBe(stored);
});

it("applies the bot-only order to visible server pins and keeps other bots out", async () => {
  function Bots() {
    const bots = ["a", "b", "c"].map(id => ({ id, name: id }));
    const pins = useMixedPins("one", bots, [], [], notify);
    return createElement("div", null, createElement("button", { id: "apply", onClick: () => pins.review.apply({
      pins: ["b", "not-pinned", "a"].map(id => ({ key: "bot:" + id, label: id })),
      revision: "example", notes: [], folded: false,
    }) }), pins.render([], b => b.name, () => null, () => null));
  }
  await act(async () => root.render(createElement(Bots)));
  expect(rows()).toEqual([]);
  await act(async () => document.getElementById("apply")!.click());
  expect(rows()).toEqual(["bot:b", "bot:a", "bot:c"]);
  await render("two");
  await act(async () => root.render(createElement(Bots)));
  expect(rows()).toEqual(["bot:b", "bot:a", "bot:c"]);
});
