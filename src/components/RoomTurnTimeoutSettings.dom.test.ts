// @vitest-environment happy-dom
import { act, createElement, type Dispatch, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { relayLink, setRelayLink } from "@/lib/relay-server";
import { configStatusFromFrame } from "@/lib/config-status-frame";
import { type Action, type AppState, initialState, reducer, StoreContext } from "@/state/store";
import { RoomTurnTimeoutSettings } from "./RoomTurnTimeoutSettings";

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
    expect(input.value).toBe("45");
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
