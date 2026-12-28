// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloOwnerRuntimeControls } from "./ZaloOwnerRuntimeControls";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("requires consent before starting and lets the owner stop", async () => {
  setLocale("vi");
  const calls: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>; calls.push(body);
    return Response.json({ state: body.action === "start" ? "running" : body.action === "stop" ? "stopping" : "stopped" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = () => host.querySelector("button")!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerRuntimeControls, { accountId: "bot", grantId: "grant", connectionId: "session" })));
    await act(async () => {});
    expect(button().textContent).toBe("Bắt đầu trợ lý");
    expect(button().disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button().click(); });
    expect(calls).toContainEqual({ action: "start", accountId: "bot", grantId: "grant", connectionId: "session", consent: true });
    expect(button().textContent).toBe("Dừng trợ lý");
    await act(async () => { button().click(); });
    expect(calls).toContainEqual({ action: "stop", accountId: "bot" });
    expect(button().disabled).toBe(true);
  } finally { await act(async () => root.unmount()); }
});
