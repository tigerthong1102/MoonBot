// @vitest-environment happy-dom
import { createElement } from "react";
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
    flushSync(() => root.render(createElement(ZaloOaRuntimeControls, { appId: "1", accountId: "2" })));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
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
