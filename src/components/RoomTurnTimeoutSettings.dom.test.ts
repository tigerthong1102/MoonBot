// @vitest-environment happy-dom
import { act, createElement, type Dispatch, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { bindBrowserSession, relayLink, setRelayLink } from "@/lib/relay-server";
import { configStatusFromFrame } from "@/lib/config-status-frame";
import { type Action, type AppState, initialState, reducer, StoreContext } from "@/state/store";
import { RoomTurnTimeoutSettings } from "./RoomTurnTimeoutSettings";
import { StoreSourceContext } from "@/state/store-context";
import { createAppStore } from "@/state/app-store";

afterEach(() => vi.unstubAllGlobals());

it.each([{}, { rooms: { turnTimeoutMinutes: 10 } }])("keeps the draft when the server answers %j and lets the user retry", async (reply) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const config = configStatusFromFrame({
    composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
    rooms: { turnTimeoutMinutes: 12 }, localVm: { mode: "shared", maxInstances: 1 },
    features: { skillAuthoring: true }, language: "vi", profile: { name: "Ken", email: "" },
  });
  const confirmed = { ...config, rooms: { turnTimeoutMinutes: 45 } };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(reply)).mockResolvedValueOnce(Response.json(confirmed));
  vi.stubGlobal("fetch", fetch);
  const dispatch = vi.fn();
  const value = {
    state: { ...initialState, config }, dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn(),
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(StoreContext.Provider, { value }, createElement(RoomTurnTimeoutSettings))));
    const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
    const save = () => act(async () => { input.focus(); input.blur(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "45");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await save();
    expect(dispatch).not.toHaveBeenCalled();
    expect(input.value).toBe("45");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("settings.roomTurns.error"));
    await save();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "roomTurnTimeoutSaved", since: 0, minutes: 45 });
    expect(reducer(value.state, dispatch.mock.calls[0][0]).config).toEqual(confirmed);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each([
  { event: "local profile save", minutes: 45 },
  { event: "newer config", minutes: 60 },
  { event: "unrelated live frame", minutes: 45 },
  { event: "already applied frame", minutes: 45 },
  { event: "different workspace", minutes: 12 },
  { event: "workspace round trip", minutes: 12 },
  { event: "relay change", minutes: 12 },
  { event: "change back", minutes: 12 },
])("does not replay an obsolete PUT snapshot after a $event", async ({ event, minutes }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const config = configStatusFromFrame({
    composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
    rooms: { turnTimeoutMinutes: 12 }, localVm: { mode: "shared", maxInstances: 1 },
    features: { skillAuthoring: true }, language: "vi", profile: { name: "Before", email: "" },
  });
  const stale = { ...config, rooms: { turnTimeoutMinutes: 45 } };
  const relay = { fetch: vi.fn(), close: vi.fn() };
  const reply = Promise.withResolvers<Response>();
  const fetch = vi.fn(() => reply.promise);
  vi.stubGlobal("fetch", fetch);
  let send!: Dispatch<Action>;
  let current!: AppState;
  function Probe() {
    const [state, dispatch] = useReducer(reducer, { ...initialState, config });
    current = state;
    send = dispatch;
    const value = { state, dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() };
    return createElement(StoreContext.Provider, { value }, createElement(RoomTurnTimeoutSettings));
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Probe)));
    const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "45");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input.focus(); input.blur(); });
    expect(input.disabled).toBe(true);
    const profile = { name: "Current", email: "" };
    const team = { id: "other", name: "Other" };
    const live = configStatusFromFrame({
      ...config, profile, features: { skillAuthoring: false }, privacy: { usageData: false, dailyCheckin: false, offTheGrid: true },
      openai: { configured: true }, savedKeys: { ttsKey: { configured: true } },
      billing: { currency: "EUR" }, budgets: { monthlyUsd: 3 }, rooms: { turnTimeoutMinutes: minutes },
    });
    await act(async () => {
      if (event === "local profile save") send({ type: "profileSaved", profile });
      else if (event === "relay change") setRelayLink(relay);
      else if (event === "unrelated live frame") send({ type: "configStatus", config: { ...live, rooms: { turnTimeoutMinutes: 12 } } });
      else if (event === "different workspace" || event === "workspace round trip") {
        send({ type: "configStatus", config: { ...live, team } });
        if (event === "workspace round trip") send({ type: "configStatus", config: live });
      } else {
        send({ type: "configStatus", config: event === "change back" ? { ...stale, rooms: { turnTimeoutMinutes: 90 } } : stale });
        send({ type: "configStatus", config: live });
      }
    });
    const sameDraftScope = event === "local profile save" || event === "unrelated live frame";
    expect(input.value).toBe(sameDraftScope ? "45" : String(minutes));
    expect(input.disabled).toBe(sameDraftScope);
    await act(async () => reply.resolve(Response.json(stale)));
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/config", expect.objectContaining({
      method: "PUT", body: JSON.stringify({ rooms: { turnTimeoutMinutes: 45 } }),
    }));
    if (event === "relay change") expect(current.config).toEqual(config);
    else if (event === "local profile save") expect(current.config).toEqual({ ...stale, profile });
    else {
      expect(current.config).toEqual(event === "different workspace" ? { ...live, team } : live);
      expect(current.config?.privacy?.offTheGrid).toBe(true);
    }
    expect(input.value).toBe(String(minutes));
    expect(input.disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    if (relayLink() === relay) setRelayLink(null);
    act(() => root.unmount());
    host.remove();
  }
});


describe("room timeout draft scope", () => {
  const team = { id: "fixture-a", name: "Workspace A" };
  const otherTeam = { id: "fixture-b", name: "Workspace B" };
  const base = () => configStatusFromFrame({
    composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
    rooms: { turnTimeoutMinutes: 12 }, localVm: { mode: "shared", maxInstances: 1 },
    team, cloudHome: true, profile: { name: "Original", email: "" },
  });
  const fixtures = [
    { kind: "team change", invalid: true, minutes: 12 },
    { kind: "team ABA", invalid: true, minutes: 12 },
    { kind: "cloud boundary", invalid: true, minutes: 12 },
    { kind: "timeout change", invalid: true, minutes: 60 },
    { kind: "timeout ABA", invalid: true, minutes: 12 },
    { kind: "relay change", invalid: true, minutes: 12 },
    { kind: "relay ABA", invalid: true, minutes: 12 },
    { kind: "owner change", invalid: true, minutes: 12 },
    { kind: "owner ABA", invalid: true, minutes: 12 },
    { kind: "session rotation", invalid: true, minutes: 12 },
    { kind: "same session", invalid: false, minutes: 45 },
    { kind: "unrelated config", invalid: false, minutes: 45 },
  ];
  it.each(fixtures)("binds an unfinished room draft to its original scope after $kind", async ({ kind, invalid, minutes }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const config = base();
    let current!: AppState;
    let send!: Dispatch<Action>;
    const fetch = vi.fn(async (_path: string, init?: RequestInit) => Response.json({
      ...current.config, rooms: JSON.parse(String(init?.body)).rooms,
    }));
    const relay = { fetch: vi.fn(async (_path: string, request?: { body?: Uint8Array | null }) => Response.json({
      ...current.config, rooms: JSON.parse(new TextDecoder().decode(request?.body ?? undefined)).rooms,
    })), close: vi.fn() };
    function Probe() {
      const [state, dispatch] = useReducer(reducer, { ...initialState, config });
      current = state; send = dispatch;
      return createElement(StoreContext.Provider, { value: { state, dispatch, flushBotPatches: vi.fn(),
        refreshInstances: vi.fn(), refreshModels: vi.fn() } }, createElement(RoomTurnTimeoutSettings));
    }
    setRelayLink(null);
    bindBrowserSession(kind.startsWith("relay") ? "" : "fixture-session-a", kind.startsWith("relay") ? undefined : "fixture-owner-a");
    vi.stubGlobal("fetch", fetch);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(Probe)));
      const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
      const edit = (value: string) => act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await edit("45");
      expect(input.value).toBe("45");
      expect(fetch).not.toHaveBeenCalled(); expect(relay.fetch).not.toHaveBeenCalled();
      await act(async () => {
        if (kind === "team change" || kind === "team ABA") {
          send({ type: "configStatus", config: { ...config, team: otherTeam } });
          if (kind === "team ABA") send({ type: "configStatus", config });
        } else if (kind === "cloud boundary") send({ type: "configStatus", config: { ...config, cloudHome: false } });
        else if (kind === "timeout change" || kind === "timeout ABA") {
          send({ type: "configStatus", config: { ...config, rooms: { turnTimeoutMinutes: 60 } } });
          if (kind === "timeout ABA") send({ type: "configStatus", config });
        } else if (kind === "relay change" || kind === "relay ABA") {
          setRelayLink(relay);
          if (kind === "relay ABA") setRelayLink(null);
        } else if (kind === "owner change" || kind === "owner ABA") {
          bindBrowserSession("fixture-session-b", "fixture-owner-b");
          if (kind === "owner ABA") bindBrowserSession("fixture-session-a", "fixture-owner-a");
        } else if (kind === "session rotation") bindBrowserSession("fixture-session-b", "fixture-owner-a");
        else if (kind === "same session") bindBrowserSession("fixture-session-a", "fixture-owner-a");
        else send({ type: "profileSaved", profile: { name: "Updated", email: "" } });
      });
      const scopeBeforeBlur = current.config;
      await act(async () => input.blur());
      if (invalid) {
        expect(fetch).not.toHaveBeenCalled();
        expect(relay.fetch).not.toHaveBeenCalled();
        expect(current.config).toEqual(scopeBeforeBlur);
      } else {
        expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/config", expect.objectContaining({
          method: "PUT", body: JSON.stringify({ rooms: { turnTimeoutMinutes: 45 } }),
        }));
        expect(relay.fetch).not.toHaveBeenCalled();
        expect(current.config).toEqual({ ...scopeBeforeBlur, rooms: { turnTimeoutMinutes: 45 } });
      }
      expect(input.value).toBe(String(minutes));
      expect(host.querySelector('[role="alert"]')).toBeNull();
      if (kind === "team change" || kind === "relay change") {
        await edit("30");
        await act(async () => input.blur());
        expect(current.config?.rooms?.turnTimeoutMinutes).toBe(30);
        expect(input.value).toBe("30");
        expect((kind === "relay change" ? relay.fetch : fetch)).toHaveBeenCalledOnce();
      }
    } finally {
      act(() => root.unmount());
      host.remove();
      setRelayLink(null);
      bindBrowserSession("");
    }
  });

  it.each(["relay ABA", "owner ABA", "same owner rotation", "old error"])("does not apply a pending old response after %s", async kind => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const config = base();
    let current!: AppState;
    let send!: Dispatch<Action>;
    const reply = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => reply.promise);
    const relay = { fetch: vi.fn(), close: vi.fn() };
    function Probe() {
      const [state, dispatch] = useReducer(reducer, { ...initialState, config });
      current = state; send = dispatch;
      return createElement(StoreContext.Provider, { value: { state, dispatch, flushBotPatches: vi.fn(),
        refreshInstances: vi.fn(), refreshModels: vi.fn() } }, createElement(RoomTurnTimeoutSettings));
    }
    setRelayLink(null);
    bindBrowserSession(kind.startsWith("relay") ? "" : "fixture-session-a", kind.startsWith("relay") ? undefined : "fixture-owner-a");
    vi.stubGlobal("fetch", fetch);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(Probe)));
      const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
      await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "45");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.blur());
      expect(fetch).toHaveBeenCalledOnce();
      await act(async () => {
        if (kind === "relay ABA") { setRelayLink(relay); setRelayLink(null); }
        else if (kind === "owner ABA") {
          bindBrowserSession("fixture-session-b", "fixture-owner-b"); bindBrowserSession("fixture-session-a", "fixture-owner-a");
        } else if (kind === "same owner rotation") bindBrowserSession("fixture-session-b", "fixture-owner-a");
        else send({ type: "configStatus", config: { ...config, team: otherTeam } });
      });
      const latest = current.config;
      await act(async () => reply.resolve(kind === "old error"
        ? Response.json({ error: "old fixture denial" }, { status: 400 })
        : Response.json({ ...config, rooms: { turnTimeoutMinutes: 45 } })));
      expect(current.config).toEqual(latest);
      expect(input.value).toBe("12");
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(fetch).toHaveBeenCalledOnce();
      expect(relay.fetch).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
      setRelayLink(null);
      bindBrowserSession("");
    }
  });
});

it("rejects a stale blur in the same render as an authoritative workspace change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const config = configStatusFromFrame({
    composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
    rooms: { turnTimeoutMinutes: 12 }, localVm: { mode: "shared", maxInstances: 1 },
    team: { id: "a", name: "A" },
  });
  const store = createAppStore<AppState, Action, unknown>(reducer, { ...initialState, config });
  const value = { ...store, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() };
  const fetch = vi.fn(async () => Response.json({ ...store.getState().config, rooms: { turnTimeoutMinutes: 45 } }));
  vi.stubGlobal("fetch", fetch);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(StoreSourceContext.Provider, { value }, createElement(RoomTurnTimeoutSettings))));
    const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "45");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("45");
    const next = { ...config, team: { id: "b", name: "B" } };
    // Both happen before React renders the new scope, while the previous native input is still focused.
    await act(async () => {
      store.dispatch({ type: "configStatus", config: next });
      input.blur();
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(store.getState().config).toEqual(next);
    expect(input.value).toBe("12");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});


it("flushes an already received config frame before a blur can PUT to the old scope", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const config = configStatusFromFrame({
    composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
    rooms: { turnTimeoutMinutes: 12 }, localVm: { mode: "shared", maxInstances: 1 },
    team: { id: "a", name: "A" },
  });
  // Hold the frame until the event reader explicitly applies it, just as in the interval before RAF.
  const store = createAppStore<AppState, Action, Action>(reducer, { ...initialState, config }, () => () => {});
  const stop = store.handleFrames(frame => store.dispatch(frame));
  const value = { ...store, readForAction: () => { store.flushFrames(); return store.getState(); },
    flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() };
  const fetch = vi.fn(async () => Response.json({ ...store.getState().config, rooms: { turnTimeoutMinutes: 45 } }));
  vi.stubGlobal("fetch", fetch);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(StoreSourceContext.Provider, { value }, createElement(RoomTurnTimeoutSettings))));
    const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "45");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const next = { ...config, team: { id: "b", name: "B" } };
    await act(async () => {
      store.enqueueFrame({ type: "configStatus", config: next });
      expect(store.getState().config).toBe(config);
      input.blur();
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(store.getState().config).toEqual(next);
    expect(input.value).toBe("12");
  } finally {
    stop();
    act(() => root.unmount());
    host.remove();
  }
});

it.each([
  { source: "plain StoreContext", settled: "success", phase: "editing" },
  { source: "plain StoreContext", settled: "error", phase: "saving" },
  { source: "StoreSource", settled: "error", phase: "editing" },
  { source: "StoreSource", settled: "success", phase: "saving" },
])("does not let workspace A hold or overwrite B ($source, A $settled, B $phase)", async ({ source, settled, phase }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const config = configStatusFromFrame({
    composio: { configured: false }, box: { configured: false }, vps: { configured: false, sshAlias: "" },
    rooms: { turnTimeoutMinutes: 12 }, localVm: { mode: "shared", maxInstances: 1 },
    team: { id: "a", name: "A" },
  });
  const currentB = { ...config, team: { id: "b", name: "B" } };
  const a = Promise.withResolvers<Response>(), b = Promise.withResolvers<Response>();
  let calls = 0;
  const fetch = vi.fn((_path: string, _init: RequestInit) => ++calls === 1 ? a.promise : b.promise);
  vi.stubGlobal("fetch", fetch);
  const store = createAppStore<AppState, Action, Action>(reducer, { ...initialState, config });
  const actions = { flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() };
  let send: Dispatch<Action> = store.dispatch;
  let latest = () => store.getState();
  function PlainProbe() {
    const [state, dispatch] = useReducer(reducer, { ...initialState, config });
    send = dispatch; latest = () => state;
    return createElement(StoreContext.Provider, { value: { state, dispatch, ...actions } },
      createElement(RoomTurnTimeoutSettings));
  }
  const value = { ...store, ...actions, readForAction: () => { store.flushFrames(); return store.getState(); } };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(source === "StoreSource"
      ? createElement(StoreSourceContext.Provider, { value }, createElement(RoomTurnTimeoutSettings))
      : createElement(PlainProbe)));
    const input = host.querySelector<HTMLInputElement>("#room-turn-timeout")!;
    const edit = (text: string) => act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = () => act(async () => input.blur());
    await edit("45");
    await save();
    expect(fetch).toHaveBeenCalledOnce();
    expect(input.disabled).toBe(true);
    // The A request remains unresolved (the fixture intentionally ignores cancellation).
    await act(async () => send({ type: "configStatus", config: currentB }));
    expect(input.disabled).toBe(false);
    expect(input.value).toBe("12");
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    await edit("30");
    if (phase === "saving") {
      await save();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(input.disabled).toBe(true);
    }
    await act(async () => a.resolve(settled === "success"
      ? Response.json({ ...config, rooms: { turnTimeoutMinutes: 45 } })
      : Response.json({ error: "old A refusal" }, { status: 400 })));
    expect(latest().config).toEqual(currentB);
    expect(input.value).toBe("30");
    expect(input.disabled).toBe(phase === "saving");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    if (phase === "editing") await save();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: "PUT", body: JSON.stringify({ rooms: { turnTimeoutMinutes: 30 } }) });
    expect(fetch.mock.calls[1][1].signal?.aborted).toBe(false);
    await act(async () => b.resolve(Response.json({ ...currentB, rooms: { turnTimeoutMinutes: 30 } })));
    expect(latest().config).toEqual({ ...currentB, rooms: { turnTimeoutMinutes: 30 } });
    expect(input.value).toBe("30");
    expect(input.disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    a.resolve(Response.json({}));
    b.resolve(Response.json({}));
    act(() => root.unmount());
    host.remove();
  }
});
