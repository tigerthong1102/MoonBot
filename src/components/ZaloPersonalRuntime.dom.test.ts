// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloPersonalRuntime } from "./ZaloPersonalRuntime";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("discards directory results that arrive after consent is withdrawn", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (body.action === "status") return Response.json({ state: "stopped" });
    if (body.action === "list") return Response.json({ grants: [] });
    return await new Promise<Response>(resolve => { finish = resolve; });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const consent = Array.from(host.querySelectorAll("label")).find(label => label.textContent?.includes("allow this device to load"))!.querySelector<HTMLInputElement>("input")!;
    await act(async () => { consent.click(); });
    const load = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Load contacts")!;
    await act(async () => { load.click(); });
    await act(async () => { consent.click(); });
    await act(async () => { finish(Response.json({ friends: [{ id: "321", name: "Private fixture" }], hasMore: false })); });
    expect(host.textContent).not.toContain("Private fixture");
  } finally { await act(async () => root.unmount()); }
});

it("requires new automatic consent after enrolling another conversation", async () => {
  const requests: Record<string, string>[] = [], first = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", second = "71ab96cd-b118-4055-9f3f-d8d1b66ee901";
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); requests.push(body);
    if (body.action === "status") return Response.json({ state: "stopped", autoAvailable: true });
    if (body.action === "list") return Response.json({ grants: [{ grantId: first, conversationId: "321", senderId: "321", conversationType: "direct" }] });
    if (body.action === "enroll") return Response.json({ grantId: second });
    return Response.json({ state: "listening" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const selects = host.querySelectorAll("select"), scope = selects[selects.length - 1]!;
    await act(async () => { scope.value = first; scope.dispatchEvent(new Event("change", { bubbles: true })); });
    const automatic = Array.from(host.querySelectorAll("label")).find(label => label.textContent?.includes("Automatically generate"))!.querySelector<HTMLInputElement>("input")!;
    await act(async () => { automatic.click(); }); expect(automatic.checked).toBe(true);
    const input = host.querySelector<HTMLInputElement>('input[pattern]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "654"); input.dispatchEvent(new Event("input", { bubbles: true })); host.querySelector<HTMLInputElement>('form input[type="checkbox"]')!.click(); });
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(automatic.checked).toBe(false);
    await act(async () => { Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Start receiving"))!.click(); });
    expect(requests.find(row => row.action === "start")).toMatchObject({ grantId: second });
    expect(requests.find(row => row.action === "start")).not.toHaveProperty("autoConfirmed");
  } finally { await act(async () => root.unmount()); }
});

it("shows the active automatic destination after reopening settings", async () => {
  const grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return body.action === "status" ? Response.json({ state: "listening", autoAvailable: true, autoState: "idle", activeScope: { grantId, automatic: true } }) :
      Response.json({ grants: [{ grantId, conversationId: "321", senderId: "321", conversationType: "direct" }] });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try { await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); }); expect(host.textContent).toContain("Automatic reply destination: Direct message: 321 / 321"); }
  finally { await act(async () => root.unmount()); }
});

it("restores the active scope when settings reopen", async () => {
  const grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return body.action === "status" ? Response.json({ state: "listening", activeScope: { grantId, automatic: false } }) :
      Response.json({ grants: [{ grantId, conversationId: "321", senderId: "321", conversationType: "direct" }] });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const selects = host.querySelectorAll("select"); expect(selects[selects.length - 1]?.value).toBe(grantId);
    expect(Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Show received messages"))?.disabled).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it("requires owner consent before enabling an explicit direct scope", async () => {
  setLocale("vi"); const calls: string[] = [], requests: Record<string, string>[] = [], grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  let finishSend!: (response: Response) => void;
  const sendResult = new Promise<Response>(resolve => { finishSend = resolve; });
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); calls.push(body.action); requests.push(body);
    if (body.action === "status") return Response.json({ state: "stopped", autoAvailable: true });
    if (body.action === "list") return Response.json({ grants: [] });
    if (body.action === "enroll") return Response.json({ grantId });
    if (body.action === "start") return Response.json({ state: "listening", autoState: "idle" });
    if (body.action === "read") return Response.json({ events: [{ messageId: "42", timestamp: 1800000000000, text: "fixture" }] });
    if (body.action === "send") return sendResult;
    return Response.json({ state: "stopped" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const input = host.querySelector<HTMLInputElement>('input[pattern]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "321"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]') ?? host.querySelector<HTMLButtonElement>("form button")!;
    expect(submit.disabled).toBe(true);
    const permission = Array.from(host.querySelectorAll("label")).find(label => label.textContent?.includes("cho phép lưu tin"))!;
    await act(async () => { permission.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(calls).toContain("enroll");
    expect(requests.find(row => row.action === "enroll")).toMatchObject({ accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", confirmed: true });
    const automatic = Array.from(host.querySelectorAll("label")).find(label => label.textContent?.includes("Cho phép mô hình cục bộ"))!;
    await act(async () => { automatic.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const start = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Bắt đầu nhận"))!;
    await act(async () => { start.click(); });
    expect(requests.find(row => row.action === "start")).toMatchObject({ automatic: true, autoConfirmed: true });
    expect(host.textContent).toContain("Đang nhận tin");
    const read = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Xem tin đã nhận"))!;
    await act(async () => { read.click(); }); expect(host.textContent).toContain("fixture");
    const reply = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Trả lời")!;
    await act(async () => { reply.click(); });
    const text = host.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(text, "Phản hồi"); text.dispatchEvent(new Event("input", { bubbles: true })); });
    const confirm = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).at(-1)!;
    await act(async () => { confirm.click(); });
    const send = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Gửi một lần")!;
    await act(async () => { send.click(); });
    expect(requests.find(row => row.action === "send")).toMatchObject({ accountId: "123", grantId, sourceId: "42", text: "Phản hồi", confirmed: true });
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(text, "Bản nháp mới"); text.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { finishSend(Response.json({ state: "sent" })); });
    expect(text.value).toBe("Bản nháp mới");
    expect(host.textContent).toContain("Zalo đã xác nhận yêu cầu gửi");
    const revokeLabel = Array.from(host.querySelectorAll("label")).find(label => label.textContent?.includes("Xóa quyền"))!;
    await act(async () => { revokeLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const revoke = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Xóa quyền"))!;
    await act(async () => { revoke.click(); });
    expect(host.textContent).not.toContain("Hội thoại được chọn để tự trả lời:");
  } finally { await act(async () => root.unmount()); }
});

it("loads contacts only with consent and fills the chosen direct conversation", async () => {
  setLocale("vi"); const calls: string[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); calls.push(body.action);
    if (body.action === "status") return Response.json({ state: "stopped", autoAvailable: false });
    if (body.action === "list") return Response.json({ grants: [] });
    if (body.action === "directory") return Response.json({ friends: [{ id: "321", name: "Fixture" }], hasMore: false });
    return Response.json({});
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const load = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Tải danh bạ")!;
    expect(load.disabled).toBe(true); expect(calls).not.toContain("directory");
    const label = Array.from(host.querySelectorAll("label")).find(item => item.textContent?.includes("đồng ý cho thiết bị tải danh bạ"))!;
    await act(async () => { label.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { load.click(); });
    const friend = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Fixture"))!;
    await act(async () => { friend.click(); });
    expect(host.querySelector<HTMLInputElement>('input[pattern]')!.value).toBe("321");
  } finally { await act(async () => root.unmount()); }
});

it("requires explicit consent for the private self-command scope", async () => {
  setLocale("vi"); const requests: Record<string, unknown>[] = [], grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); requests.push(body);
    if (body.action === "status") return Response.json({ state: "stopped", autoAvailable: true });
    if (body.action === "list") return Response.json({ grants: [] });
    if (body.action === "self-enroll") return Response.json({ grantId, conversationId: "456" });
    return Response.json({});
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const button = Array.from(host.querySelectorAll("button")).find(item => item.textContent === "Dùng Cloud của tôi")!;
    expect(button.disabled).toBe(true);
    const label = Array.from(host.querySelectorAll("label")).find(item => item.textContent?.includes("đồng ý dùng Cloud của tôi"))!;
    await act(async () => { label.querySelector<HTMLInputElement>("input")!.click(); });
    await act(async () => { button.click(); });
    expect(requests.find(row => row.action === "self-enroll")).toEqual({ action: "self-enroll", accountId: "123", confirmed: true });
    expect(host.textContent).toContain("Gửi /startupbot theo sau bởi câu hỏi");
    expect(host.querySelector<HTMLInputElement>("input[type=checkbox]:checked")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});
