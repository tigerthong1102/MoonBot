// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloOaReplyControls } from "./ZaloOaReplyControls";

afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("shows recipient and possible fees, and requires approval before sending once", async () => {
  setLocale("vi"); const calls: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>; calls.push(body);
    if (body.action === "previewReply") return Response.json({ actionId: "fixture", digest: "proof", text: body.text,
      source: { sourceId: "source", senderId: "3", sourceText: "question" } });
    return Response.json({ state: "unknown" });
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(ZaloOaReplyControls, { appId: "1", accountId: "2", grantId: "grant",
      events: [{ messageId: "source", text: "question", timestamp: 1 }] })));
    expect(host.textContent).toContain("có thể tính phí");
    (host.querySelector('input[type="radio"]') as HTMLInputElement).click();
    const area = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "reply");
    area.dispatchEvent(new Event("input", { bubbles: true }));
    const review = [...host.querySelectorAll("button")].find(button => button.textContent === "Xem lại tin trả lời")!;
    await vi.waitFor(() => expect(review.disabled).toBe(false)); review.click();
    await vi.waitFor(() => expect(host.textContent).toContain("ID người nhận: 3"));
    expect(host.textContent).toContain("question");
    const send = [...host.querySelectorAll("button")].find(button => button.textContent === "Gửi tin đã duyệt")!;
    expect(send.disabled).toBe(true); expect(calls).toHaveLength(1);
    (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    await vi.waitFor(() => expect(send.disabled).toBe(false)); send.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Chưa xác định tin đã gửi hay chưa"));
    expect(calls).toHaveLength(2); expect(calls[1]).toMatchObject({ action: "sendReply", confirmed: true, acknowledgePossibleFees: true });
    expect(host.textContent).not.toContain("Gửi tin đã duyệt");
  } finally { flushSync(() => root.unmount()); host.remove(); }
});
