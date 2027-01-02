// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { installCompany } from "../apps/ai-pilot/opc-ui.js";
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
  SettingsModal: () => createElement("div", { "data-settings-sheet": "" }),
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

const thread = "73000b14-49b7-41d7-90d9-4104753421aa";
const routes = () => dispatched.filter(action => ["togglePlugins", "toggleAppSettings", "revealThread"].includes(action.type));

function fragment(hash: string) {
  const oldURL = location.href;
  history.replaceState(history.state, "", location.pathname + location.search + hash);
  const event = new HashChangeEvent("hashchange", { oldURL, newURL: location.href });
  flushSync(() => window.dispatchEvent(event));
  return event;
}

async function withDraft(check: (field: HTMLInputElement, calls: string[], save: () => void) => Promise<void>) {
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  const previous = { config: state.config, appSettingsOpen: state.appSettingsOpen };
  state.config = configStatusFromFrame({ language: "en", profile: { name: "A", email: "a@example.test" } } as ConfigStatusFrame);
  state.appSettingsOpen = true;
  const done = renderAt("/?lang=vi#settings");
  const saved = Promise.withResolvers<Response>();
  try {
    const panel = document.querySelector("[data-settings-sheet]")!;
    panel.innerHTML = '<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
    const el = (id: string) => document.getElementById(id)!;
    const calls: string[] = [];
    const company = { id: "studio", name: "Studio" };
    const setup = installCompany({
      el, profilesOnly: true, locale: "en", profileLocale: "en", languageNames: { en: "English" }, owner: () => "fixture",
      api: async (_, { action }) => {
        calls.push(String(action));
        if (action === "list") return Response.json({ companies: [company], version: 1 });
        if (action === "read") return Response.json({ id: company.id, profile: company, revision: 1, registrationAvailable: true });
        if (action === "registrationRead") return Response.json({ id: company.id, registration: null, revision: 0 });
        if (action === "registrationSave") return saved.promise;
        throw Error("Unexpected action");
      },
    });
    setup("profiles");
    (el("opc") as HTMLDetailsElement).open = true;
    await vi.waitFor(() => expect(panel.querySelector("#opcContent button")).toBeTruthy());
    panel.querySelector<HTMLButtonElement>("#opcContent button")!.click();
    await vi.waitFor(() => expect(panel.querySelector("[data-registration-open]")).toBeTruthy());
    panel.querySelector<HTMLButtonElement>("[data-registration-open]")!.click();
    await vi.waitFor(() => expect(panel.querySelector("[name=legalName]")).toBeTruthy());
    const field = panel.querySelector<HTMLInputElement>("[name=legalName]")!;
    field.value = "My draft";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    dispatched = [];
    await check(field, calls, () => saved.resolve(Response.json({ id: company.id, revision: 1 })));
  } finally {
    done();
    Object.assign(state, previous);
    vi.unstubAllEnvs();
  }
}

afterEach(() => { delete (window as { ogb?: unknown }).ogb; fromMain = null; vi.unstubAllGlobals(); });

it.each(["#counter-zalo", "#connect-gmail", "#conversation=" + thread])("keeps a connected profile draft until discard before %s", hash =>
  withDraft(async (field, calls) => {
    fragment(hash);
    expect(routes()).toEqual([]);
    expect(location.search + location.hash).toBe("?lang=vi#settings");
    document.querySelector<HTMLButtonElement>("[data-discard] button:first-child")!.click();
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe("My draft");
    expect(routes()).toEqual([]);
    fragment(hash);
    flushSync(() => document.querySelector<HTMLButtonElement>("[data-discard] button:last-child")!.click());
    expect(location.search + location.hash).toBe("?lang=vi");
    expect(routes()).toEqual(hash.startsWith("#conversation=") ? [
      { type: "toggleAppSettings", open: false }, { type: "revealThread", threadId: thread },
    ] : [{ type: "togglePlugins", open: true, surface: "apps", search: hash === "#counter-zalo" ? "Zalo" : hash }]);
    expect(calls).toEqual(["list", "read", "registrationRead"]);
  }));

it("only accepts the latest fragment while a profile draft is open", () => withDraft(async field => {
  const pending: Array<() => void> = [];
  field.form!.addEventListener("startupbot:leave-profile", event => pending.push((event as CustomEvent<() => void>).detail));
  const stale = fragment("#conversation=" + thread);
  fragment("#counter-pos");
  flushSync(() => window.dispatchEvent(stale));
  expect(pending).toHaveLength(2);
  flushSync(() => pending[0]!());
  expect(routes()).toEqual([]);
  expect(location.hash).toBe("#settings");
  fragment("#unrelated");
  flushSync(() => pending[1]!());
  expect(location.hash).toBe("#unrelated");
  expect(routes()).toEqual([]);
  fragment("#connect-gmail");
  expect(location.hash).toBe("#unrelated");
  flushSync(() => pending[2]!());
  expect(routes()).toEqual([{ type: "togglePlugins", open: true, surface: "apps", search: "#connect-gmail" }]);
}));

it("does not navigate or replay a save when a link arrives mid-write", () => withDraft(async (field, calls, save) => {
  field.form!.requestSubmit();
  expect(calls.at(-1)).toBe("registrationSave");
  fragment("#connect-gmail");
  fragment("#conversation=" + thread);
  expect(location.hash).toBe("#settings");
  expect(field.isConnected).toBe(true);
  expect(document.querySelector("[data-discard]")).toBeNull();
  expect(routes()).toEqual([]);
  save();
  await vi.waitFor(() => expect(calls.at(-1)).toBe("read"));
  expect(calls).toEqual(["list", "read", "registrationRead", "registrationSave", "read"]);
  expect(routes()).toEqual([]);
}));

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
