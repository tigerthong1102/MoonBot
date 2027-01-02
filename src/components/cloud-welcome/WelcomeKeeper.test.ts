// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_ONBOARDING } from "@/lib/onboarding";
import { setLocale } from "@/lib/i18n";

const fixture = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const value = {
    state: {} as any,
    listeners,
    api: null as any,
    set(next: any) { value.state = next; listeners.forEach((listener) => listener()); },
    dispatch(action: any) {
      if (action.type === "configStatus") value.set({ ...value.state, config: action.config });
    },
  };
  return value;
});
vi.mock("@/state/store", async (original) => {
  const actual = await original<typeof import("@/state/store")>();
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => { fixture.listeners.add(listener); return () => { fixture.listeners.delete(listener); }; };
  return {
    ...actual,
    api: (...args: unknown[]) => fixture.api(...args),
    useStore: () => ({ state: useSyncExternalStore(subscribe, () => fixture.state), dispatch: fixture.dispatch, refreshInstances: vi.fn() }),
  };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/thread-preferences", () => ({ useShowThreads: () => true }));
vi.mock("@/components/CloudTrialNotice", () => ({ useCloudPlanSnapshot: () => null }));
vi.mock("@/components/EngineSetup", () => ({ EngineSetup: () => null }));
vi.mock("@/components/TeamLibraryPanel", () => ({ TeamLibraryPanel: () => null }));
import { CloudWelcome } from "./CloudWelcome";
import { WelcomeKeeper } from "./WelcomeKeeper";
import { resetCloudWelcome, saveWelcomeHints, useCloudWelcome, WELCOME_SAVE_RETRY_MS } from "@/lib/cloud-welcome";
import { bindBrowserSession, browserStorageOwner } from "@/lib/relay-server";

const owner = { hosted: false, canSave: true, cloudHome: true };

let host: HTMLDivElement;
let root: Root;
let server: any;

function Harness() {
  const welcome = useCloudWelcome();
  return createElement(Fragment, null, welcome.ended ? null : createElement(CloudWelcome), createElement(WelcomeKeeper, { viewer: owner }));
}
function welcomeNow() {
  let value: ReturnType<typeof useCloudWelcome> | null = null;
  function Probe() { value = useCloudWelcome(); return null; }
  const probe = createRoot(document.createElement("div"));
  flushSync(() => probe.render(createElement(Probe)));
  flushSync(() => probe.unmount());
  return value!;
}

beforeEach(() => {
  setLocale("en");
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  fixture.state = {
    connected: true, selectedId: "b1", activeView: "chat", routines: [], groups: [], bots: [{ id: "b1", threadId: "t1", name: "Maus" }],
    instances: [{ instanceId: "claude" }], config: { cloudHome: true, onboarding: { ...EMPTY_ONBOARDING }, profile: { name: "", email: "", aboutMe: "" } },
  };
  server = structuredClone(fixture.state.config);
  // Like the server: each save applies when it arrives, and every answer is the whole config as it is then.
  fixture.api = vi.fn((_path: string, init?: RequestInit) => {
    const patch = JSON.parse(String(init?.body ?? "{}"));
    if (patch.onboarding) server = { ...server, onboarding: { ...server.onboarding, ...patch.onboarding } };
    return Promise.resolve().then(() => structuredClone(server));
  });
  window.ogb = { platform: "darwin", workspaces: { state: vi.fn().mockResolvedValue({ local: false, name: "Studio Cloud" }), menu: vi.fn() } } as unknown as typeof window.ogb;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  delete window.ogb;
  vi.unstubAllGlobals();
});

describe("an end of the welcome kept on this device", () => {
  it.each(["cloud-welcome-done", "cloud-setup-hidden"])("checks %s before retrying after a lost write confirmation", async (end) => {
    resetCloudWelcome();
    fixture.api.mockImplementationOnce(async () => {
      server.onboarding.hintsSeen = [end];
      throw new Error("Interrupted response");
    });
    expect(await saveWelcomeHints(fixture.state.config.onboarding, [end], fixture.dispatch, async () => {})).toBe(false);
    flushSync(() => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(localStorage.getItem("omb.cloudWelcome.done")).toBeNull());
    expect(fixture.api.mock.calls.map(([, init]: [string, RequestInit?]) => init?.method ?? "GET")).toEqual(["PUT", "GET"]);
  });

  it.each([{}, { hintsSeen: ["cloud-welcome-done"] }])("retains Hide when a refresh or save lacks confirmation", async (onboarding) => {
    localStorage.setItem("omb.cloudWelcome.done", "cloud-setup-hidden");
    resetCloudWelcome();
    fixture.api.mockResolvedValue({ onboarding });
    await act(async () => root.render(createElement(Harness)));
    expect(fixture.api.mock.calls.map(([, init]: [string, RequestInit?]) => init?.method ?? "GET"))
      .toEqual("hintsSeen" in onboarding ? ["GET", "PUT"] : ["GET"]);
    expect(localStorage.getItem("omb.cloudWelcome.done")).toBe("cloud-setup-hidden");
  });

  it("preserves Hide setup across a restart when only Done reached the Cloud", async () => {
    resetCloudWelcome();
    server.onboarding.hintsSeen = ["cloud-welcome-done"];
    fixture.state.config = structuredClone(server);
    fixture.api.mockRejectedValueOnce(new Error("offline"));
    expect(await saveWelcomeHints(server.onboarding, ["cloud-setup-hidden"], fixture.dispatch, async () => {})).toBe(false);
    resetCloudWelcome();
    flushSync(() => root.render(createElement(Harness)));
    await vi.waitFor(() => expect(localStorage.getItem("omb.cloudWelcome.done")).toBeNull());
    expect(server.onboarding.hintsSeen).toContain("cloud-setup-hidden");
    expect(server.onboarding.hintsSeen).toContain("cloud-welcome-done");
  });

  it("keeps the welcome away, reaches the Cloud's record when it can, and is then let go", async () => {
    localStorage.setItem("omb.cloudWelcome.done", "1");
    resetCloudWelcome();
    flushSync(() => root.render(createElement(Harness)));
    expect(document.body.textContent).not.toContain("What should Studio Cloud start with?");
    await vi.waitFor(() => expect(server.onboarding.hintsSeen).toContain("cloud-welcome-done"));
    await vi.waitFor(() => expect(localStorage.getItem("omb.cloudWelcome.done")).toBeNull());
    expect(welcomeNow().doneHere).toBe(false);
  });
});


describe("reconciling a local welcome receipt is owner-only", () => {
  const teamOwner = { ...owner, hosted: true, teamRole: "owner" };
  const invitedAdmin = { ...teamOwner, teamRole: "admin" };
  const methods = () => fixture.api.mock.calls.map(([, init]: [string, RequestInit?]) => init?.method ?? "GET");
  const render = (viewer: typeof teamOwner) => act(async () => root.render(createElement(WelcomeKeeper, { viewer })));
  const remember = (receipt = "cloud-setup-hidden") => {
    localStorage.setItem("omb.cloudWelcome.done", receipt);
    resetCloudWelcome();
  };
  const receipt = () => localStorage.getItem("omb.cloudWelcome.done");
  const busy = () => Object.assign(new Error("busy"), { status: 409 });

  it.each(["cloud-setup-hidden", "1"])("keeps an owner's %s receipt without requests as an invited admin", async marker => {
    remember(marker);
    await render(invitedAdmin);
    expect(methods()).toEqual([]);
    expect(receipt()).toBe(marker);
    expect(welcomeNow().doneHere).toBe(true);
    await render(teamOwner);
    await vi.waitFor(() => expect(receipt()).toBeNull());
    expect(methods()).toEqual(["GET", "PUT"]);
    expect(server.onboarding.hintsSeen).toContain(marker === "1" ? "cloud-welcome-done" : marker);
  });

  it("does not discard a receipt merely because an invited admin sees a matching record", async () => {
    const end = "cloud-setup-hidden";
    remember(end);
    server.onboarding.hintsSeen = [end];
    fixture.state.config = structuredClone(server);
    await render(invitedAdmin);
    expect(methods()).toEqual([]);
    expect(receipt()).toBe(end);
    await render(teamOwner);
    expect(methods()).toEqual([]);
    expect(receipt()).toBeNull();
  });

  it("stops before the first PUT if owner permission disappears during the refresh", async () => {
    remember();
    const read = Promise.withResolvers<unknown>();
    fixture.api.mockImplementationOnce(() => read.promise);
    await render(teamOwner);
    expect(methods()).toEqual(["GET"]);
    await render(invitedAdmin);
    await act(async () => read.resolve(structuredClone(server)));
    expect(methods()).toEqual(["GET"]);
    expect(receipt()).toBe("cloud-setup-hidden");
    await render(teamOwner);
    await vi.waitFor(() => expect(receipt()).toBeNull());
    expect(methods()).toEqual(["GET", "GET", "PUT"]);
  });

  it("does not retry a busy owner PUT after the viewer becomes an invited admin during the wait", async () => {
    remember();
    vi.useFakeTimers();
    try {
      fixture.api.mockResolvedValueOnce(structuredClone(server)).mockRejectedValueOnce(busy());
      await render(teamOwner);
      expect(methods()).toEqual(["GET", "PUT"]);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await render(invitedAdmin);
      await act(async () => vi.advanceTimersByTimeAsync(WELCOME_SAVE_RETRY_MS + 1));
      expect(methods()).toEqual(["GET", "PUT"]);
      expect(receipt()).toBe("cloud-setup-hidden");
      await render(teamOwner);
      expect(methods()).toEqual(["GET", "PUT", "GET", "PUT"]);
      expect(receipt()).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("does not send a second PUT after a busy retry's GET crosses into an invited admin view", async () => {
    remember();
    vi.useFakeTimers();
    try {
      const retryRead = Promise.withResolvers<unknown>();
      fixture.api.mockResolvedValueOnce(structuredClone(server)).mockRejectedValueOnce(busy()).mockImplementationOnce(() => retryRead.promise);
      await render(teamOwner);
      expect(methods()).toEqual(["GET", "PUT"]);
      await act(async () => vi.advanceTimersByTimeAsync(WELCOME_SAVE_RETRY_MS + 1));
      expect(methods()).toEqual(["GET", "PUT", "GET"]);
      await render(invitedAdmin);
      await act(async () => retryRead.resolve(structuredClone(server)));
      expect(methods()).toEqual(["GET", "PUT", "GET"]);
      expect(receipt()).toBe("cloud-setup-hidden");
      await render(teamOwner);
      expect(methods()).toEqual(["GET", "PUT", "GET", "GET", "PUT"]);
      expect(receipt()).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("does not consume the receipt on a late confirmation after the owner view was left", async () => {
    remember();
    const reply = Promise.withResolvers<unknown>();
    fixture.api.mockResolvedValueOnce(structuredClone(server)).mockImplementationOnce(() => reply.promise);
    await render(teamOwner);
    expect(methods()).toEqual(["GET", "PUT"]);
    await render(invitedAdmin);
    server.onboarding.hintsSeen = ["cloud-setup-hidden"];
    await act(async () => reply.resolve(structuredClone(server)));
    expect(methods()).toEqual(["GET", "PUT"]);
    expect(receipt()).toBe("cloud-setup-hidden");
    await render(teamOwner);
    await vi.waitFor(() => expect(receipt()).toBeNull());
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it("does not resend from a stale owner refresh after the browser session changes", async () => {
    remember();
    bindBrowserSession("fixture-owner-session", "fixture-owner");
    try {
      const read = Promise.withResolvers<unknown>();
      const actors: Array<string | undefined> = [];
      const serve = fixture.api.getMockImplementation()!;
      fixture.api.mockImplementation((path: string, init?: RequestInit) => {
        actors.push(browserStorageOwner());
        return serve(path, init);
      });
      fixture.api.mockImplementationOnce(() => {
        actors.push(browserStorageOwner());
        return read.promise;
      });
      await render(teamOwner);
      expect(methods()).toEqual(["GET"]);
      expect(actors).toEqual(["fixture-owner"]);
      // The role view may not have been redrawn yet; the transport is already different.
      bindBrowserSession("fixture-admin-session", "fixture-admin");
      await act(async () => read.resolve(structuredClone(server)));
      expect(methods()).toEqual(["GET"]);
      expect(actors).toEqual(["fixture-owner"]);
      expect(receipt()).toBe("cloud-setup-hidden");
      await render(invitedAdmin);
      // The synthetic transport and the role view must both return to the authorized owner.
      bindBrowserSession("fixture-owner-session", "fixture-owner");
      expect(browserStorageOwner()).toBe("fixture-owner");
      await render(teamOwner);
      await vi.waitFor(() => expect(receipt()).toBeNull());
      expect(methods()).toEqual(["GET", "GET", "PUT"]);
      expect(actors).toEqual(["fixture-owner", "fixture-owner", "fixture-owner"]);
    } finally { bindBrowserSession(""); }
  });
});
