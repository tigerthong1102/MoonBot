// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloOwnerQr } from "./ZaloOwnerQr";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setLocale("en"); });

it.each(["button", "revocation"])("shows a local QR, keeps only the opaque handle and clears it on %s", async action => {
  vi.useFakeTimers(); setLocale("vi");
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", expires = Date.now() + 120_000, onConnection = vi.fn();
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); calls.push(body.action);
    if (body.action === "begin") return Response.json({ state: "pending", id, expires, loginUrl: "https://zalo.me/s/fixture" });
    if (body.action === "check") return Response.json({ state: "verified", id, expires, accountId: "fixture-bot" });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloOwnerQr, { onConnection })));
    await act(async () => { host.querySelector("button")!.click(); });
    expect(host.querySelector("svg")).not.toBeNull();
    expect(host.textContent).toContain("Quét mã");
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onConnection).toHaveBeenCalledWith(id);
    expect(host.querySelector("svg")).toBeNull();
    expect(host.textContent).toContain("Đã xác minh bot");
    await act(async () => { if (action === "button") host.querySelector("button")!.click();
      else window.dispatchEvent(new Event("startupbot-zalo-scope-changed")); });
    expect(onConnection).toHaveBeenLastCalledWith(undefined);
    expect(calls).toEqual(["begin", "check", "cancel"]);
  } finally { await act(async () => root.unmount()); }
});

it("clears a verified connection when another window replaces it", async () => {
  vi.useFakeTimers();
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", expires = Date.now() + 120_000, onConnection = vi.fn();
  let checks = 0;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "begin") return Response.json({ state: "pending", id, expires, loginUrl: "https://zalo.me/s/fixture" });
    if (body.action === "check") return Response.json(++checks === 1 ? { state: "verified", id, expires } : { state: "unavailable" });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloOwnerQr, { onConnection })));
    await act(async () => { host.querySelector("button")!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onConnection).toHaveBeenLastCalledWith(id);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(onConnection).toHaveBeenLastCalledWith(undefined);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it("expires a pending QR even if the status response never arrives", async () => {
  vi.useFakeTimers();
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", expires = Date.now() + 3000, onConnection = vi.fn();
  let respond: ((response: Response) => void) | undefined;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "begin") return Response.json({ state: "pending", id, expires, loginUrl: "https://zalo.me/s/fixture" });
    if (body.action === "check") return new Promise<Response>(resolve => { respond = resolve; });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloOwnerQr, { onConnection })));
    await act(async () => { host.querySelector("button")!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(respond).toBeDefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(host.querySelector("svg")).toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => { respond!(Response.json({ state: "verified", id, expires })); });
    expect(onConnection).not.toHaveBeenCalledWith(id);
  } finally { await act(async () => root.unmount()); }
});
