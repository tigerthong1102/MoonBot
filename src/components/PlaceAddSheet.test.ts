// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { suggestedLocalName } from "@/lib/places";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("./cloud-buy/CloudMascotScene", () => ({ CloudMascotScene: () => null }));
const { NewLocalFromMenu, OwnServerLink, RailSheet } = await import("./PlaceAddSheet");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root | null = null, ask: (() => void) | null = null;
const create = vi.fn(async (_name: string, _color: unknown) => ({ outcome: "made" as const, id: "work" }));
beforeEach(() => {
  setLocale("en");
  vi.clearAllMocks();
  Object.assign(window, { ogb: { workspaces: { places: vi.fn(async () => ({ places: [], add: { cloud: false, link: false, address: false } })), onChanged: () => () => {},
    local: { create, edit: vi.fn(), remove: vi.fn() }, onNewLocal: (callback: () => void) => { ask = callback; return () => { ask = null; }; } } } });
  host = document.createElement("div"); document.body.append(host);
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; host.remove(); document.body.innerHTML = ""; });

it("a new workspace's first names: Work, Personal, then Workspace 2, 3 and on, whichever no place has", () => {
  expect(suggestedLocalName([])).toBe("Work");
  expect(suggestedLocalName(["work"])).toBe("Personal");
  expect(suggestedLocalName(["Work", "Personal", "Workspace 2"])).toBe("Workspace 3");
});

it("the Server menu's New workspace on this computer opens the same step on this computer's own page, where no rail stands yet", async () => {
  root = createRoot(host);
  await act(async () => { root!.render(createElement(NewLocalFromMenu)); });
  expect(document.querySelector("[data-place-add-sheet]")).toBeNull();
  await act(async () => { ask!(); });
  const form = document.querySelector('[data-place-add="local"]')!;
  expect(form.querySelector<HTMLInputElement>("[data-local-name]")!.value).toBe("Work");
  await act(async () => { (form as HTMLFormElement).requestSubmit(); for (let i = 0; i < 4; i++) await Promise.resolve(); });
  expect(create.mock.calls).toEqual([["Work", "blue"]]);
  expect(document.querySelector("[data-place-add-sheet]"), "made: main opens it, and the rail appears with two places").toBeNull();
  await act(async () => { ask!(); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(document.querySelector("[data-place-add-sheet]"), "Escape: no dead end").toBeNull();
});

it("a parent re-render with a new onClose keeps focus inside the sheet instead of handing it back to the opener", async () => {
  const opener = document.createElement("button"); document.body.append(opener); opener.focus();
  const sheet = (onClose: () => void) => createElement(RailSheet, { focusKey: "server", onClose, children: [createElement("button", { key: "a" }, "A"), createElement("button", { key: "b", "data-second": "" }, "B")] });
  root = createRoot(host);
  await act(async () => { root!.render(sheet(() => {})); });
  const second = document.querySelector<HTMLButtonElement>("[data-second]")!;
  second.focus();
  await act(async () => { root!.render(sheet(() => {})); });
  expect(document.activeElement).toBe(second);
  await act(async () => { root!.render(createElement("div")); });
  expect(document.activeElement, "closing still returns focus to the opener").toBe(opener);
});

it("OwnServerLink surfaces online non-mobile Tailscale peers and fills the address when clicked", async () => {
  const probe = vi.fn(async () => ({ outcome: "found" as const, label: "Work Mac", version: "0.1.180", transport: "https" as const }));
  const tailscalePeers = vi.fn(async () => ({
    tailnet: { name: "ada.ts.net", magicDnsSuffix: "tail1234.ts.net" },
    peers: [
      { id: "p1", hostName: "work-mac", dnsName: "work-mac.tail1234.ts.net", tailnet: "tail1234.ts.net", addresses: ["100.64.0.2"], os: "macos", online: true, active: true },
      { id: "p2", hostName: "iphone", dnsName: "iphone.tail1234.ts.net", tailnet: "tail1234.ts.net", addresses: ["100.64.0.3"], os: "ios", online: true, active: false },
      { id: "p3", hostName: "asleep-pc", dnsName: "asleep-pc.tail1234.ts.net", tailnet: "tail1234.ts.net", addresses: ["100.64.0.4"], os: "windows", online: false, active: false },
    ],
  }));
  Object.assign(window, { ogb: { workspaces: { probe, tailscalePeers, add: vi.fn(async () => ({ outcome: "connected" as const })) } } });
  root = createRoot(host);
  await act(async () => { root!.render(createElement(OwnServerLink, { onBack: null, onConnected: () => {} })); for (let i = 0; i < 4; i++) await Promise.resolve(); });
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-tailscale-peer]")];
  expect(buttons.map((b) => b.textContent)).toEqual(["Work Mac"]);
  await act(async () => { buttons[0]!.click(); });
  const input = document.querySelector<HTMLInputElement>("[data-own-server-link]")!;
  expect(input.value).toBe("work-mac.tail1234.ts.net");
});

it.each([false, true])("keeps the verified name, pairing and lending consent scoped to the selected address (inline %s)", async (inline) => {
  const first = "https://studio.example.invalid", next = "https://office.example.invalid";
  const probe = vi.fn(async (value: string) => ({
    outcome: "found", origin: value, label: value === first ? "Studio" : "Office", version: "1.0", transport: "https",
  }));
  const add = vi.fn(async () => ({ outcome: "connected" }));
  const wish = vi.fn(async () => true);
  Object.assign(window, { ogb: { workspaces: { probe, add }, lendComputer: { wish } } });
  vi.useFakeTimers();
  try {
    root = createRoot(host);
    await act(async () => { root!.render(createElement(OwnServerLink, { inline, onBack: null, onConnected: vi.fn() })); });
    const address = host.querySelector<HTMLInputElement>("[data-own-server-link]")!;
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(address, value);
      address.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(450); });
    const submit = () => act(async () => { host.querySelector("form")!.requestSubmit(); });
    const button = host.querySelector<HTMLButtonElement>("[data-own-server-connect]")!;
    await type(first);
    await settle();
    expect(button.textContent).toContain("Studio");
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-lend-add] [role=switch]")!.click(); });
    expect(host.querySelector("[data-lend-add]")?.getAttribute("data-lend-add")).toBe("on");
    expect(wish).not.toHaveBeenCalled();
    const code = host.querySelector<HTMLInputElement>("[data-own-server-code]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(code, "ABCD-EFGH-JKLM");
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(probe).toHaveBeenLastCalledWith(first, "ABCD-EFGH-JKLM");
    await type(next);
    await submit();
    expect(add).not.toHaveBeenCalled();
    expect(button.disabled).toBe(true);
    expect(host.querySelector("[data-connect-found]")).toBeNull();
    expect(wish).not.toHaveBeenCalled();
    await settle();
    expect(probe).toHaveBeenLastCalledWith(next, "");
    expect(button.textContent).toContain("Office");
    expect(host.querySelector("[data-lend-add]")?.getAttribute("data-lend-add")).toBe("off");
    expect(wish).not.toHaveBeenCalled();
    await submit();
    expect(wish.mock.calls).toEqual([[next, false]]);
    expect(add.mock.calls).toEqual([["link", next, ""]]);
  } finally {
    vi.useRealTimers();
  }
});

it("submits once per attempt, preserves the pairing code and revokes each failed attempt before retry", async () => {
  const origin = "http://192.168.1.20:8799";
  const address = "192.168.1.20:8799/pair#code=ABCD-EFGH-JKLM";
  const probe = vi.fn(async () => ({ outcome: "found", origin, label: "Office", transport: "private-http" }));
  const add = vi.fn(async () => ({ outcome: "problem", problem: "unreachable" }));
  const wish = vi.fn(async (_target: string, _on: boolean, _attempt?: string) => true);
  Object.assign(window, { ogb: { workspaces: { probe, add }, lendComputer: { wish } } });
  vi.useFakeTimers();
  try {
    root = createRoot(host);
    await act(async () => { root!.render(createElement(OwnServerLink, {
      start: { address, locked: false, title: "Office" }, onBack: null, onConnected: vi.fn(),
    })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-lend-add] [role=switch]")!.click(); });
    expect(wish).not.toHaveBeenCalled();
    const form = host.querySelector("form")!;
    await act(async () => { form.requestSubmit(); form.requestSubmit(); });
    const attempt = wish.mock.calls[0]?.[2];
    expect(attempt).toEqual(expect.any(String));
    expect(wish.mock.calls).toEqual([[origin, true, attempt], [origin, false, attempt]]);
    expect(add.mock.calls).toEqual([["link", origin + "/pair#code=ABCD-EFGH-JKLM", ""]]);
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    await act(async () => { form.requestSubmit(); });
    expect(add).toHaveBeenCalledTimes(2);
    const retry = wish.mock.calls[2]?.[2];
    expect(retry).toEqual(expect.any(String));
    expect(retry).not.toBe(attempt);
    expect(wish.mock.calls.slice(2)).toEqual([[origin, true, retry], [origin, false, retry]]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([undefined, "1.0"])("isolates the detected host in a right-to-left connection form with version %s", async (version) => {
  const address = "https://studio.example.invalid";
  const label = version ? "سرور C++" : "12-West-3";
  const probe = vi.fn(async () => ({ outcome: "found", origin: address, label, version, transport: "https" }));
  Object.assign(window, { ogb: { workspaces: { probe } } });
  host.dir = "rtl";
  vi.useFakeTimers();
  try {
    root = createRoot(host);
    await act(async () => { root!.render(createElement(OwnServerLink, {
      start: { address, locked: true, title: "Studio" }, expect: "Studio", onBack: null, onConnected: vi.fn(),
    })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(host.querySelector("h2 bdi")?.textContent).toBe("Studio");
    const line = host.querySelector("[data-connect-found]")!;
    expect([...line.querySelectorAll("bdi")].map(node => node.textContent)).toEqual(version ? [label, version] : [label]);
    expect(line.textContent).toContain(version ? label + " · StartupBot " + version : label);
    expect(host.querySelector("[data-own-server-connect] bdi")?.textContent).toBe(label);
    expect([...host.querySelectorAll("[data-connect-other-server] bdi")].map(node => node.textContent)).toEqual([label, "Studio"]);
  } finally {
    vi.useRealTimers();
  }
});

it("revokes a pending grant without opening a server after leaving the form", async () => {
  const origin = "https://studio.example.invalid";
  const probe = vi.fn(async () => ({ outcome: "found", origin, label: "Studio", transport: "https" }));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const wish = vi.fn(async (_target: string, on: boolean, _attempt?: string) => { if (on) await pending; return true; });
  const add = vi.fn(), onConnected = vi.fn();
  Object.assign(window, { ogb: { workspaces: { probe, add }, lendComputer: { wish } } });
  vi.useFakeTimers();
  try {
    root = createRoot(host);
    await act(async () => { root!.render(createElement(OwnServerLink, {
      start: { address: origin, locked: false }, inline: true, onBack: null, onConnected,
    })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-lend-add] [role=switch]")!.click(); });
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(wish.mock.calls).toEqual([[origin, true, expect.any(String)]]);
    await act(async () => { root!.render(null); });
    await act(async () => { release(); });
    expect(add).not.toHaveBeenCalled();
    expect(onConnected).not.toHaveBeenCalled();
    expect(wish.mock.calls).toEqual([[origin, true, expect.any(String)], [origin, false, wish.mock.calls[0]![2]]]);
  } finally {
    vi.useRealTimers();
  }
});

it("withdraws the exact native request on leaving Pair again while the probe is pending", async () => {
  const origin = "https://studio.example.invalid";
  const probe = vi.fn(async () => ({ outcome: "found", origin, label: "Studio", transport: "https" }));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const add = vi.fn(async (_choice: string, _link: string, _code: string, _id?: string) => { await pending; return false; });
  const cancelAdd = vi.fn(async () => {}), onConnected = vi.fn();
  Object.assign(window, { ogb: { workspaces: { probe, add, cancelAdd } } });
  vi.useFakeTimers();
  try {
    root = createRoot(host);
    await act(async () => { root!.render(createElement(OwnServerLink, {
      start: { address: origin, locked: true }, inline: true, onBack: null, onConnected,
    })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(add.mock.calls).toEqual([["link", origin, "", expect.any(String)]]);
    expect(cancelAdd).not.toHaveBeenCalled();
    await act(async () => { root!.render(null); });
    expect(cancelAdd.mock.calls).toEqual([[add.mock.calls[0]![3]]]);
    await act(async () => { finish(); });
    expect(onConnected).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("stages lending under the same id withdrawn when an opted-in connection closes", async () => {
  const origin = "https://studio.example.invalid";
  const probe = vi.fn(async () => ({ outcome: "found", origin, label: "Studio", transport: "https" }));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const add = vi.fn(async () => { await pending; return false; });
  const cancelAdd = vi.fn(async () => {}), wish = vi.fn(async (_origin: string, _on: boolean, _attempt?: string, _defer?: boolean) => true);
  Object.assign(window, { ogb: { workspaces: { probe, add, cancelAdd }, lendComputer: { wish } } });
  vi.useFakeTimers();
  try {
    root = createRoot(host);
    await act(async () => { root!.render(createElement(OwnServerLink, {
      start: { address: origin, locked: false }, inline: true, onBack: null, onConnected: vi.fn(),
    })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-lend-add] [role=switch]")!.click(); });
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(wish.mock.calls).toEqual([[origin, true, expect.any(String), true]]);
    const id = wish.mock.calls[0]![2];
    expect(add.mock.calls).toEqual([["link", origin, "", id]]);
    await act(async () => { root!.render(null); });
    expect(cancelAdd.mock.calls).toEqual([[id]]);
    await act(async () => { finish(); });
    expect(wish.mock.calls.at(-1)).toEqual([origin, false, id]);
  } finally {
    vi.useRealTimers();
  }
});
