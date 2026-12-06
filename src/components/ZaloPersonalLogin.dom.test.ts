// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloPersonalLogin } from "./ZaloPersonalLogin";

afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("shows account review before securely saving a personal session", async () => {
  setLocale("vi"); const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", actions: string[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ available: true, accounts: [] });
    const body = JSON.parse(String(init.body)); actions.push(body.action);
    if (path.includes("/runtime")) return Response.json(body.action === "list" ? { grants: [] } : { state: "stopped" });
    if (body.action === "begin") return Response.json({ id });
    if (body.action === "status") return Response.json({ state: "review", accountId: "123", name: "Fixture" });
    return Response.json({ state: "saved" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalLogin)); });
    expect(host.textContent).toContain("Zalo cá nhân");
    await act(async () => { host.querySelector("button")!.click(); });
    expect(host.textContent).toContain("Fixture");
    const save = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Lưu phiên"))!;
    expect(save.disabled).toBe(true); expect(actions).not.toContain("save");
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { save.click(); });
    expect(actions.filter(value => value === "save")).toHaveLength(1);
    expect(host.textContent).toContain("Đã lưu phiên an toàn");
  } finally { flushSync(() => root.unmount()); }
});
