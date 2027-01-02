// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { configStatusFromFrame } from "@/lib/config-status-frame";
import { initialState, StoreContext } from "@/state/store";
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
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "configStatus", config: confirmed });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
