// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { preferZalo } from "@/lib/zalo-market";
import { initialState } from "@/state/store";

vi.mock("@/lib/zalo-market", () => ({ preferZalo: vi.fn(() => false) }));

const inventory = vi.hoisted(() => ({ services: {} as Record<string, { connected: boolean }> }));

vi.mock("@/state/store", async (original) => ({ ...await original<typeof import("@/state/store")>(), useStore: () => ({ state: initialState, dispatch: vi.fn() }) }));
vi.mock("@/lib/connected-apps", () => ({ preloadConnectedApps: async () => ({ services: inventory.services, authoritative: true }) }));
vi.mock("./bot-settings/useBotApps", () => ({ loadAppCards: async () => new Map([["github", { slug: "github", label: "GitHub", logo: null, domain: "github.com" }]]) }));

import { SidebarConnectApps } from "./SidebarConnectApps";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function pill(services: Record<string, { connected: boolean }>, circle = false) {
  inventory.services = services;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(SidebarConnectApps, { circle })); });
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const button = document.querySelector<HTMLButtonElement>('[data-sidebar-nav="apps"]')!;
  const seen = { label: circle ? button.getAttribute("aria-label") : button.firstElementChild!.textContent, faces: [...button.querySelectorAll("[data-app-face]")].map((face) => face.getAttribute("data-app-face")) };
  act(() => root.unmount());
  document.body.innerHTML = "";
  return seen;
}

it("asks to connect apps until one is connected, then is simply the way into Apps", async () => {
  expect(await pill({})).toEqual({ label: "Connect Apps", faces: ["gmail", "slack", "notion"] });
  expect(await pill({ github: { connected: false } }), "an app that is only listed is not connected").toEqual({ label: "Connect Apps", faces: ["gmail", "slack", "notion"] });
  expect(await pill({ github: { connected: true } })).toEqual({ label: "Apps", faces: ["github", "gmail", "slack"] });
  expect((await pill({ github: { connected: true } }, true)).label, "and on the collapsed rail").toBe("Apps");
});

it("keeps Zalo first for the Vietnamese market without displacing a linked app in the compact footer", async () => {
  vi.mocked(preferZalo).mockReturnValue(true);
  try {
    expect(await pill({})).toEqual({ label: "Connect Apps", faces: ["zalo", "gmail", "slack"] });
    expect(await pill({ github: { connected: true } })).toEqual({ label: "Apps", faces: ["zalo", "github", "gmail"] });
  } finally {
    vi.mocked(preferZalo).mockReturnValue(false);
  }
});

it("keeps the apps button named and switches back to the full label as the footer grows", async () => {
  let measure!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect() {}
  });
  inventory.services = {};
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(SidebarConnectApps)));
    const button = host.querySelector<HTMLButtonElement>('[data-sidebar-nav="apps"]')!;
    const label = button.querySelector("[data-apps-label]")!;
    let width = 72;
    Object.defineProperty(button, "clientWidth", {get: () => width});
    Object.defineProperty(label, "scrollWidth", {get: () => 94});
    act(() => measure());
    expect(button.getAttribute("aria-label")).toBe("Connect Apps");
    expect(button.title).toBe("Connect Apps");
    expect(label.classList.contains("invisible")).toBe(true);
    width = 200;
    act(() => measure());
    expect(label.classList.contains("invisible")).toBe(false);
    expect(button.textContent).toContain("Connect Apps");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
