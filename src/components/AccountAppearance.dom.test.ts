// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { accountChief, AccountIconsProvider, parseIcons } from "@/lib/account-icons";
import { AccountAppearance } from "./AccountAppearance";

it("keeps department leads and team members independent from Ken", () => {
  const ken = {defaultBot:{}, chiefOfStaff:true, title:"CEO"};
  expect(accountChief(ken)).toBe(true);
  expect(accountChief({...ken, section:"Sales"})).toBe(false);
  expect(accountChief({...ken, defaultBot:{person:"example"}})).toBe(false);
  expect(accountChief({...ken, hidden:true})).toBe(false);
});

const initial = { owner:"fixture-a", home:"", mascot:"", homeRevision:"", mascotRevision:"" };
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("rejects upload and URL payloads sent as mascot or Home icons", () => {
  expect(parseIcons({...initial, mascot:"https://example.test/custom.png"})).toBeNull();
  expect(parseIcons({...initial, home:"data:image/png,foo"})).toBeNull();
  expect(parseIcons({...initial, mascot:"animal-cat-2", home:"JP:gassho"})).toBeTruthy();
});

it("renders every built-in Home and refreshes the mascot without writing back on another device's change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let data = initial;
  let changed = () => {};
  const discovery = vi.fn(async (input: Record<string,string>) => {
    if (input.action === "appearance.save") {
      if (input.owner !== data.owner || input.revision !== data.homeRevision) throw Error("Conflict");
      data = {...data, home:input.value!, homeRevision:"second"};
    }
    return data;
  });
  const account = { discovery, onChange: (callback: () => void) => { changed = callback; } };
  vi.stubGlobal("ogb", { personalAccount: account });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(AccountIconsProvider, { children: createElement(AccountAppearance) })));
    const select = host.querySelector("select")!;
    expect(select.options.length).toBe(209);
    expect(host.querySelector("input[type=file]")).toBeNull();
    await act(async () => {
      select.value = "JP:gassho";
      select.dispatchEvent(new Event("change", { bubbles:true }));
    });
    expect(discovery).toHaveBeenLastCalledWith({owner:initial.owner, action:"appearance.save", field:"home",
      revision:"",value:"JP:gassho"});
    expect(host.querySelector("summary + label svg path")).not.toBeNull();
    data = {...data, home:"JP:machiya", homeRevision:"third", mascot:"animal-dog", mascotRevision:"first"};
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(select.value).toBe("JP:machiya");
    expect(host.querySelector("[data-animal-variants]")).not.toBeNull();
    expect(discovery.mock.calls.filter(([input])=>input.action === "appearance.save")).toHaveLength(1);
    data = {...initial, owner:"fixture-b"};
    await act(async () => changed());
    expect(host.querySelector("select")?.value).toBe("");
    expect(host.querySelector("[data-animal-variants]")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
