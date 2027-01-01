// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import featured from "../cloudflare/browser-app/featured-apps.json";
import { configStatusFromFrame, initialState, type Action, type AppState, type ConfigStatusFrame } from "./state/store";

const state: AppState = { ...initialState, connected: true, hydrated: true };
let dispatched: Action[] = [];
vi.mock("./state/store", async (original) => ({
  ...await original<typeof import("./state/store")>(),
  StoreProvider: ({ children }: { children: unknown }) => children,
  useStore: () => ({ state, dispatch: (action: Action) => { dispatched.push(action); }, flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} }),
}));
vi.mock("./lib/analytics", () => ({ initAnalytics: () => {}, track: () => {}, emailGateDone: () => true }));
vi.mock("@/components/lazy-screens", async (original) => ({
  ...await original<typeof import("@/components/lazy-screens")>(),
  PluginsPanel: () => createElement("input", { "aria-label": "Open connection form" }),
}));
const { default: App } = await import("./App");

let fromMain: ((section?: string) => void) | null = null;

function renderAt(path: string): () => void {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  window.history.replaceState(null, "", path);
  (window as { ogb?: unknown }).ogb = {
    environments: { onOpenSettings: () => () => {} },
    onOpenAppSettings: (cb: (section?: string) => void) => { fromMain = cb; return () => { fromMain = null; }; },
  };
  dispatched = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(createElement(App)));
  return () => { root.unmount(); container.remove(); };
}

const settingsOpened = () => dispatched.filter((action) => action.type === "toggleAppSettings");

afterEach(() => { delete (window as { ogb?: unknown }).ogb; fromMain = null; vi.unstubAllGlobals(); });

it("main's request for This computer's update or sign-out page opens Settings on that page", () => {
  const done = renderAt("/");
  try {
    fromMain?.("app");
    fromMain?.("account");
    fromMain?.(undefined);
    expect(settingsOpened()).toEqual([
      { type: "toggleAppSettings", open: true, section: "app" },
      { type: "toggleAppSettings", open: true, section: "account" },
      { type: "toggleAppSettings", open: true },
    ]);
  } finally { done(); }
});

it("main's request for the phone page opens the phone pairing, as the phone link does", () => {
  const done = renderAt("/");
  try {
    fromMain?.("phone");
    expect(settingsOpened()).toEqual([{ type: "toggleAppSettings", open: true, section: "phone", phonePairing: true }]);
  } finally { done(); }
  const linked = renderAt("/?desktop-settings=phone");
  try {
    expect(settingsOpened()).toEqual([{ type: "toggleAppSettings", open: true, section: "phone", phonePairing: true }]);
  } finally { linked(); }
});

it("reopens the requested sales app and drops the prior form when a phone reuses this window", () => {
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  const previous = { config: state.config, pluginsOpen: state.pluginsOpen };
  state.config = configStatusFromFrame({ language: "en" } as ConfigStatusFrame);
  state.pluginsOpen = true;
  const done = renderAt("/");
  const opens = () => dispatched.filter(action => action.type === "togglePlugins");
  const form = () => document.querySelector<HTMLInputElement>('input[aria-label="Open connection form"]')!;
  const open = (hash: string) => {
    window.history.replaceState(null, "", "/" + hash);
    flushSync(() => window.dispatchEvent(new Event("hashchange")));
  };
  try {
    for (const id of ["kiotviet", "sapo", "sapo"]) {
      const before = form();
      before.value = "account-specific field";
      open("#counter-" + id);
      expect(opens().at(-1)).toEqual({ type: "togglePlugins", open: true, surface: "apps", search: "@counter-" + id });
      expect(form()).not.toBe(before);
      expect(form().value).toBe("");
      expect(window.location.hash).toBe("");
    }
    for (const {slug} of featured) {
      const before = form();
      const hash = "#connect-" + slug;
      open(hash);
      expect(opens().at(-1)).toEqual({type:"togglePlugins",open:true,surface:"apps",search:hash});
      expect(form()).not.toBe(before);
      expect(window.location.hash).toBe("");
    }
    const before = form();
    const actions = opens().length;
    open("#counter-pos/transfer");
    for (const slug of ["unknown", "Gmail", "gmail?code=1", "gmail/authorize", "gmail&token=x", "gmail%2f", "zalo", "pos"]) open("#connect-" + slug);
    expect(form()).toBe(before);
    expect(opens()).toHaveLength(actions);
  } finally {
    done();
    Object.assign(state, previous);
    vi.unstubAllEnvs();
  }
});
