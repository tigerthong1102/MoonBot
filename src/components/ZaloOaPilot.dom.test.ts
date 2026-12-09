// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloOaPilot } from "./ZaloOaPilot";

afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("clears secrets and requires an explicit OA confirmation before saving", async () => {
  setLocale("vi");
  const actions: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit = {}) => {
    if (init.method !== "POST") return Response.json({ available: true, connections: [] });
    const body = JSON.parse(String(init.body)) as { action: string };
    actions.push(body.action);
    if (body.action === "start") return Response.json({ authorizationUrl: "https://oauth.zaloapp.com/v4/oa/permission?state=fixture&app_id=1&redirect_uri=https%3A%2F%2Fexample.test%2Fcallback&code_challenge=fixture" });
    if (body.action === "prepare") return Response.json({ id: "fixture", identity: { accountId: "2", name: "Fixture OA" } });
    if (body.action === "status") return Response.json({ state: "stopped" });
    if (body.action === "disconnect") return Response.json({ state: "removed" });
    return Response.json({ accountId: "2" });
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaPilot)));
    await vi.waitFor(() => expect(host.querySelectorAll("input")).toHaveLength(4));
    const fields = host.querySelectorAll("input");
    ["1", "private-app", "private-hook", "https://example.test/callback"].forEach((value, index) => { fields[index].value = value; });
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(fields[1].value).toBe(""); expect(fields[2].value).toBe("");
    await vi.waitFor(() => expect(host.querySelector("a")).not.toBeNull());
    const callback = host.querySelector("input")!; callback.value = "https://example.test/callback?state=fixture&code=private-code&oa_id=2";
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(callback.value).toBe("");
    await vi.waitFor(() => expect(host.textContent).toContain("Fixture OA"));
    expect(actions).toEqual(["start", "prepare"]);
    expect(host.textContent).not.toContain("private-code");
    const approve = host.querySelector("button")!; expect(approve.disabled).toBe(true);
    (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    await vi.waitFor(() => expect(approve.disabled).toBe(false));
    approve.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Đã lưu quyền"));
    expect(actions).toEqual(["start", "prepare", "approve", "status"]);
    const remove = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Xóa quyền trên thiết bị"))!;
    expect(remove.disabled).toBe(true);
    (remove.previousElementSibling!.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    await vi.waitFor(() => expect(remove.disabled).toBe(false));
    remove.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Đã xóa quyền trên thiết bị"));
    expect(actions).toEqual(["start", "prepare", "approve", "status", "disconnect"]);
  } finally { flushSync(() => root.unmount()); host.remove(); }
});

it("offers another OA without removing the saved account", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit = {}) => init.method === "POST" ? Response.json({}) : Response.json({ connections: [{ appId: "1", accountId: "2" }] }));
  const host = document.createElement("div"), root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaPilot)));
    await vi.waitFor(() => expect(host.textContent).toContain("Thêm tài khoản OA khác"));
    const add = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Thêm tài khoản OA khác"))!;
    add.click(); await vi.waitFor(() => expect(host.querySelectorAll("form input")).toHaveLength(4));
    const cancel = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Hủy"))!;
    cancel.click(); await vi.waitFor(() => expect(host.textContent).toContain("Thêm tài khoản OA khác"));
    expect(host.textContent).toContain("2 (1)");
  } finally { flushSync(() => root.unmount()); }
});

it("cancels a start that resolves after the settings view unmounts", async () => {
  setLocale("vi"); const calls: { action: string; startId?: string }[] = [];
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit = {}) => {
    if (init.method !== "POST") return Response.json({ connections: [] });
    const body = JSON.parse(String(init.body)) as { action: string; startId?: string }; calls.push(body);
    if (body.action === "start") return await new Promise<Response>(resolve => { finish = resolve; });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  flushSync(() => root.render(createElement(ZaloOaPilot)));
  await vi.waitFor(() => expect(host.querySelectorAll("form input")).toHaveLength(4));
  [...host.querySelectorAll<HTMLInputElement>("form input")].forEach((field, i) => { field.value = ["1", "app", "hook", "https://example.test/callback"][i]; });
  host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(calls.some(row => row.action === "start")).toBe(true));
  expect(calls.filter(row => row.action === "start")).toHaveLength(1);
  flushSync(() => root.unmount());
  finish(Response.json({ authorizationUrl: "https://oauth.zaloapp.com/v4/oa/permission" }));
  await vi.waitFor(() => expect(calls.filter(row => row.action === "cancel")).toHaveLength(2));
  const startId = calls.find(row => row.action === "start")!.startId;
  expect(startId).toBeTruthy(); expect(calls.filter(row => row.action === "cancel").every(row => row.startId === startId)).toBe(true);
});

it("requires fresh removal approval after connecting a different OA", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit = {}) => {
    if (init.method !== "POST") return Response.json({ connections: [{ appId: "1", accountId: "2" }] });
    const body = JSON.parse(String(init.body)) as { action: string };
    if (body.action === "start") return Response.json({ authorizationUrl: "https://oauth.zaloapp.com/v4/oa/permission?state=fixture&app_id=1&redirect_uri=https%3A%2F%2Fexample.test%2Fcallback&code_challenge=fixture" });
    if (body.action === "prepare") return Response.json({ id: "fixture", identity: { accountId: "3", name: "Second OA" } });
    return Response.json({ accountId: "3" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaPilot)));
    await vi.waitFor(() => expect(host.textContent).toContain("Thêm tài khoản OA khác"));
    (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Thêm tài khoản OA khác"))!.click();
    await vi.waitFor(() => expect(host.querySelectorAll("form input")).toHaveLength(4));
    [...host.querySelectorAll<HTMLInputElement>("form input")].forEach((field, i) => { field.value = ["1", "app", "hook", "https://example.test/callback"][i]; });
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector("a")).not.toBeNull());
    host.querySelector<HTMLInputElement>("form input")!.value = "https://example.test/callback?state=fixture&code=code&oa_id=3";
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.textContent).toContain("Second OA"));
    const consent = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!; expect(consent.checked).toBe(false); consent.click();
    await vi.waitFor(() => expect(host.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false));
    host.querySelector<HTMLButtonElement>("button")!.click();
    await vi.waitFor(() => expect(host.textContent).toContain("3 (1)"));
    const remove = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Xóa quyền trên thiết bị"))!;
    expect(remove.disabled).toBe(true);
  } finally { flushSync(() => root.unmount()); }
});

it("keeps the selected OA when reauthorization is cancelled", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit = {}) => init.method === "POST" ? Response.json({}) :
    Response.json({ connections: [{ appId: "1", accountId: "2", reauthorizeRequired: true }] }));
  const host = document.createElement("div"), root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaPilot)));
    await vi.waitFor(() => expect(host.textContent).toContain("Cấp quyền lại cho OA này"));
    [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Cấp quyền lại cho OA này"))!.click();
    await vi.waitFor(() => expect(host.querySelectorAll("form input")).toHaveLength(4));
    [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Hủy"))!.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Cấp quyền lại cho OA này"));
    expect(host.textContent).toContain("2 (1)");
  } finally { flushSync(() => root.unmount()); }
});
