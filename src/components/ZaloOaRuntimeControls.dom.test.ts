// @vitest-environment happy-dom
import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloOaRuntimeControls } from "./ZaloOaRuntimeControls";

afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("requires consent to receive and separately approve a sender", async () => {
  setLocale("vi"); const calls: Record<string, unknown>[] = []; let active = false;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>; calls.push(body);
    if (body.action === "activate") active = true;
    if (body.action === "status") return Response.json(active ? { url: "https://example.test/hook", candidates: ["123"], grants: [] } : { state: "stopped" });
    return Response.json({});
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(StrictMode, null, createElement(ZaloOaRuntimeControls, { appId: "1", accountId: "2" }))));
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
    const start = [...host.querySelectorAll("button")].find(b => b.textContent === "Bắt đầu nhận")!;
    expect(start.disabled).toBe(true);
    const checks = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    checks[0].click(); await vi.waitFor(() => expect(start.disabled).toBe(true));
    checks[1].click(); await vi.waitFor(() => expect(start.disabled).toBe(false)); start.click();
    await vi.waitFor(() => expect(host.textContent).toContain("123"));
    (host.querySelector('input[type="radio"]') as HTMLInputElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain("Duyệt người gửi này"));
    const approve = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Duyệt người gửi này"))!;
    expect(approve.disabled).toBe(true);
    (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    await vi.waitFor(() => expect(approve.disabled).toBe(false)); approve.click();
    await vi.waitFor(() => expect(calls.some(call => call.action === "approve" && call.senderId === "123" && call.retentionDays === 7 && call.confirmed === true)).toBe(true));
  } finally { flushSync(() => root.unmount()); host.remove(); }
});

it("requests later retained messages using the last message cursor", async () => {
  setLocale("vi"); const calls: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>; calls.push(body);
    if (body.action === "status") return Response.json({ url: "https://example.test/hook", candidates: [], grants: [{ grantId: "grant", senderId: "123", retentionDays: 7 }] });
    if (body.action === "read") return Response.json({ events: body.after ? [{ timestamp: 101, messageId: "m101", text: "later" }] :
      Array.from({ length: 100 }, (_, index) => ({ timestamp: index + 1, messageId: `m${index + 1}`, text: `text${index + 1}` })) });
    return Response.json({});
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaRuntimeControls, { appId: "1", accountId: "2" })));
    await vi.waitFor(() => expect(host.textContent).toContain("123"));
    (host.querySelector('input[type="radio"]') as HTMLInputElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain("Xem tin nhắn"));
    [...host.querySelectorAll("button")].find(b => b.textContent === "Xem tin nhắn")!.click();
    await vi.waitFor(() => expect(host.textContent).toContain("100 tin tiếp theo"));
    [...host.querySelectorAll("button")].find(b => b.textContent === "100 tin tiếp theo")!.click();
    await vi.waitFor(() => expect(host.textContent).toContain("later"));
    expect(calls.at(-1)?.after).toEqual({ timestamp: 100, messageId: "m100" });
  } finally { flushSync(() => root.unmount()); host.remove(); }
});

it("prevents changing conversations while a message read is pending", async () => {
  setLocale("vi"); let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.action === "status") return Response.json({ url: "https://example.test/hook", candidates: [], grants: [
      { grantId: "a", senderId: "123", retentionDays: 7 }, { grantId: "b", senderId: "456", retentionDays: 7 }] });
    return await new Promise<Response>(resolve => { finish = resolve; });
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaRuntimeControls, { appId: "1", accountId: "2" })));
    await vi.waitFor(() => expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(2));
    const radios = host.querySelectorAll<HTMLInputElement>('input[type="radio"]'); radios[0].click();
    await vi.waitFor(() => expect(host.textContent).toContain("Xem tin nhắn"));
    [...host.querySelectorAll("button")].find(b => b.textContent === "Xem tin nhắn")!.click();
    await vi.waitFor(() => expect(radios[1].disabled).toBe(true));
    radios[1].click(); expect(radios[0].checked).toBe(true);
    finish(Response.json({ events: [] })); await vi.waitFor(() => expect(radios[1].disabled).toBe(false));
  } finally { flushSync(() => root.unmount()); host.remove(); }
});

it("clears the OA message and its reply controls when the selected grant disappears", async () => {
  setLocale("vi");
  let revoked = false;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (input.action === "status") return Response.json({ url: "https://example.test/hook", candidates: [], replyAvailable: true,
      grants: revoked ? [] : [{ grantId: "grant", senderId: "123", retentionDays: 7 }] });
    return Response.json({ events: [{ messageId: "m1", text: "OA private fixture", timestamp: 1 }] });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
  try {
    flushSync(() => root.render(createElement(ZaloOaRuntimeControls, { appId: "1", accountId: "2" })));
    await vi.waitFor(() => expect(host.textContent).toContain("123"));
    host.querySelector<HTMLInputElement>('input[type="radio"]')!.click();
    await vi.waitFor(() => expect(button("Xem tin nhắn")).toBeDefined());
    button("Xem tin nhắn").click();
    await vi.waitFor(() => expect(host.querySelector("textarea")).not.toBeNull());
    expect(host.textContent).toContain("OA private fixture");
    revoked = true;
    host.querySelector("button")!.click();
    await vi.waitFor(() => expect(host.textContent).not.toContain("123"));
    expect(host.textContent).not.toContain("OA private fixture");
    expect(host.querySelector("textarea")).toBeNull();
  } finally { flushSync(() => root.unmount()); }
});
