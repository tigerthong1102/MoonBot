// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { pickOption } from "@/testing/select";
import { accountChief, AccountIconsProvider, parseIcons } from "@/lib/account-icons";
import { animalArt } from "../../shared/bot-body";
import { AccountAppearance } from "./AccountAppearance";
import { BotAvatar } from "./Avatar";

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

it("preserves Ken's local photo through a Home-only change until a mascot is chosen or reset", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const discovery = vi.fn(async () => initial);
  vi.stubGlobal("ogb", { personalAccount: { discovery } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const photo = "/api/attachments/ken.png";
  const picture = () => host.querySelector("img")?.getAttribute("src");
  async function refresh(mascot: string, mascotRevision: string) {
    discovery.mockResolvedValue({ ...initial, home: "JP:gassho", homeRevision: "h1", mascot, mascotRevision });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
  }
  try {
    await act(async () => root.render(createElement(AccountIconsProvider, { children: createElement(BotAvatar, {
      bot: { defaultBot: {}, chiefOfStaff: true, color: "green", avatarUrl: photo, avatarCrop: "circle" },
      animated: false,
    }) })));
    expect(picture()).toBe(photo);
    await refresh("", "");
    expect(picture()).toBe(photo);
    await refresh("animal-dog", "m1");
    expect(picture()).toBe(animalArt("animal-dog").src);
    await refresh("", "m2");
    expect(picture()).toBe(animalArt("animal-cat").src);
  } finally {
    act(() => root.unmount());
  }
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
    await pickOption(select, "JP:gassho");
    expect(discovery).toHaveBeenLastCalledWith({owner:initial.owner, action:"appearance.save", field:"home",
      revision:"",value:"JP:gassho"});
    expect(host.querySelector("summary + div > svg path")).not.toBeNull();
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

it("lets the owner retry while occluded without enabling background polling", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const discovery = vi.fn(async () => initial).mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("ogb", { personalAccount: { discovery } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await act(async () => root.render(createElement(AccountIconsProvider, { children: createElement(AccountAppearance) })));
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry).not.toBeNull();
    hidden.mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(60000);
    });
    expect(discovery).toHaveBeenCalledTimes(1);
    await act(async () => { retry.click(); retry.click(); });
    expect(discovery).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("select")?.value).toBe("");
    discovery.mockResolvedValue({ ...initial, home:"JP:gassho", homeRevision:"next" });
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(discovery).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(host.querySelector("select")?.value).toBe("JP:gassho");
  } finally {
    act(() => root.unmount());
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

it("reads changes from another device on opening the picker without saving stale choices", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const discovery = vi.fn(async (_body: unknown) => initial);
  vi.stubGlobal("ogb", { personalAccount: { discovery } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(AccountIconsProvider, { children: createElement(AccountAppearance) })));
    const details = host.querySelector("details")!;
    discovery.mockResolvedValue({ ...initial, mascot:"animal-cat", mascotRevision:"next" });
    await act(async () => { details.dispatchEvent(new Event("toggle")); });
    expect(discovery).toHaveBeenCalledTimes(1);
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(host.querySelector("[data-animal-variants]")).not.toBeNull();
    expect(discovery.mock.calls.every(([input]) => (input as {action:string}).action === "appearance.read")).toBe(true);
  } finally {
    act(() => root.unmount());
  }
});
