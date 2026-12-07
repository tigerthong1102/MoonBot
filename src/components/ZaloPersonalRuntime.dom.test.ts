// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloPersonalRuntime } from "./ZaloPersonalRuntime";

afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("restores the active scope when settings reopen", async () => {
  const grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return body.action === "status" ? Response.json({ state: "listening", activeGrantId: grantId }) :
      Response.json({ grants: [{ grantId, conversationId: "321", senderId: "321", conversationType: "direct" }] });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ZaloPersonalRuntime, { accounts: ["123"] })); });
    const selects = host.querySelectorAll("select"); expect(selects[selects.length - 1]?.value).toBe(grantId);
    expect(Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Show received messages"))?.disabled).toBe(false);
  } finally { flushSync(() => root.unmount()); }
});

it("requires owner consent before enabling an explicit direct scope", async () => {
  setLocale("vi"); const calls: string[] = [], requests: Record<string, string>[] = [], grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900";
  let finishSend!: (response: Response) => void;
  const sendResult = new Promise<Response>(resolve => { finishSend = resolve; });
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); calls.push(body.action); requests.push(body);
    if (body.action === "status") return Response.json({ state: "stopped" });
    if (body.action === "list") return Response.json({ grants: [] });
    if (body.action === "enroll") return Response.json({ grantId });
    if (body.action === "start") return Response.json({ state: "listening" });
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
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(calls).toContain("enroll");
    expect(requests.find(row => row.action === "enroll")).toMatchObject({ accountId: "123", conversationId: "321", senderId: "321", conversationType: "direct", confirmed: true });
    const start = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Bắt đầu nhận"))!;
    await act(async () => { start.click(); });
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
  } finally { flushSync(() => root.unmount()); }
});
