// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloPersonalLogin } from "./ZaloPersonalLogin";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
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
  } finally { await act(async () => root.unmount()); }
});

it("resumes polling after a transient status failure", async () => {
  setLocale("vi"); const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900"; let checks = 0;
  vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ available: true, accounts: [] });
    const body = JSON.parse(String(init.body));
    if (body.action === "begin") return Response.json({ id });
    if (body.action === "status") return ++checks === 1 ? new Response("unavailable", { status: 503 }) : Response.json({ state: "review", accountId: "123", name: "Fixture" });
    return Response.json({});
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalLogin)); });
    await act(async () => { host.querySelector("button")!.click(); });
    expect(checks).toBe(1);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2200)); });
    expect(checks).toBeGreaterThanOrEqual(2); expect(host.textContent).toContain("Fixture");
  } finally { await act(async () => root.unmount()); }
});

it("binds removal confirmation to a single named account", async () => {
  const removed: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ available: true, accounts: ["123", "456"] });
    const body = JSON.parse(String(init.body)); if (body.action === "remove") removed.push(body.accountId);
    return Response.json({});
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalLogin)); });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove "]')];
    const checks = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(buttons).toHaveLength(2); expect(buttons.every(button => button.disabled)).toBe(true);
    await act(async () => { checks[0].click(); });
    expect(buttons[0].disabled).toBe(false); expect(buttons[1].disabled).toBe(true);
    await act(async () => { checks[1].click(); });
    expect(buttons[0].disabled).toBe(true); expect(buttons[1].disabled).toBe(false);
    await act(async () => { buttons[1].click(); }); expect(removed).toEqual(["456"]);
  } finally { await act(async () => root.unmount()); }
});

it("does not leave a failed save on a dead confirmation screen", async () => {
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  let failed = false;
  vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ available: true, accounts: [] });
    const body = JSON.parse(String(init.body));
    if (body.action === "begin") return Response.json({ id });
    if (body.action === "status") return Response.json(failed ? { state: "failed" } : { state: "review", accountId: "123", name: "Fixture" });
    if (body.action === "save") { failed = true; return new Response("unavailable", { status: 503 }); }
    return Response.json({});
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalLogin)); });
    await act(async () => { host.querySelector("button")!.click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const save = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Save session"))!;
    await act(async () => { save.click(); });
    expect([...host.querySelectorAll("button")].some(button => button.textContent?.includes("Save session"))).toBe(false);
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  } finally { await act(async () => root.unmount()); }
});

it.each(["review", "saved"] as const)("checks the server state after an uncertain save: %s", async state => {
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900"; let saveAttempted = false, saves = 0;
  vi.stubGlobal("fetch", async (_path: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ available: true, accounts: [] });
    const body = JSON.parse(String(init.body));
    if (body.action === "begin") return Response.json({ id });
    if (body.action === "status") return Response.json({ state: saveAttempted ? state : "review", accountId: "123", name: "Fixture" });
    if (body.action === "save") { saveAttempted = true; saves++; return new Response("unavailable", { status: 503 }); }
    return Response.json({});
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalLogin)); });
    await act(async () => { host.querySelector("button")!.click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const save = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Save session"))!;
    await act(async () => { save.click(); }); expect(saves).toBe(1);
    if (state === "review") expect(host.textContent).toContain("Fixture");
    else { expect(host.textContent).toContain("Session saved securely"); expect([...host.firstElementChild!.children].some(node => node.getAttribute("role") === "alert")).toBe(false); }
  } finally { await act(async () => root.unmount()); }
});
