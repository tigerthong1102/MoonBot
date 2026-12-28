// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloApprovedReply } from "./ZaloApprovedReply";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setLocale("en"); });
const source = { grantId: "grant", accountId: "owner-bot", senderId: "sender-id", conversationId: "private-id", sourceId: "source-id",
  sourceText: "nội dung nguồn thử riêng", sourceTime: Date.now(), sourceExpires: Date.now() + 60_000, accountHeld: false };

it.each(["acknowledged", "disconnected", "erased"])("binds the approval to the source and handles %s", async outcome => {
  setLocale("vi");
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    expect(path).toBe("/api/zalo-official/reply");
    expect(init).toMatchObject({ mode: "same-origin", cache: "no-store", redirect: "error" });
    if (!init.body) return Response.json({ source });
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    if (body.action === "preview") return Response.json({ source, text: body.text, digest: "sha", actionId: "action-id", expires: Date.now() + 30_000 });
    if (outcome === "disconnected") throw Error("fixture disconnect");
    return Response.json({ status: "acknowledged", receiptId: "receipt-id" });
  });
  const host = document.createElement("div");
  document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply)));
    expect(host.textContent).not.toContain("nội dung nguồn thử riêng");
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("nội dung nguồn thử riêng"));
    const field = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Nội dung cuối chính xác.");
    await act(async () => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await vi.waitFor(() => expect(host.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false));
    await act(async () => { host.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); });
    await vi.waitFor(() => expect(host.querySelector("pre")?.textContent).toBe("Nội dung cuối chính xác."));
    for (const label of ["owner-bot", "sender-id", "private-id", "action-id", "không dùng AI"]) expect(host.textContent).toContain(label);
    expect(bodies).toHaveLength(1);
    const token = host.querySelector<HTMLInputElement>("input[type=password]")!;
    token.value = "927:fixture";
    if (outcome === "erased") {
      act(() => { window.dispatchEvent(new Event("startupbot-zalo-scope-changed")); });
      expect(token.value).toBe("");
      expect(host.querySelector("form, blockquote, pre, input[type=password]")).toBeNull();
      expect(host.textContent).not.toContain(source.sourceText);
      expect(bodies).toHaveLength(1);
      return;
    }
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      expect(token.value).toBe("");
    });
    await vi.waitFor(() => expect(host.textContent).toContain(outcome === "disconnected" ? "Chưa rõ tin đã tới chưa" : "receipt-id"));
    expect(host.querySelector("form")).toBeNull();
    expect(bodies[1]).toMatchObject({ action: "send", actionId: "action-id", digest: "sha", text: "Nội dung cuối chính xác.",
      sourceId: "source-id", approvedByOwner: true });
    expect(bodies[1]).not.toHaveProperty("chat_id");
    expect(bodies).toHaveLength(2);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("discards a late source read when the owner erases the source", async () => {
  const reply = Promise.withResolvers<Response>();
  const fetchSource = vi.fn(() => reply.promise);
  vi.stubGlobal("fetch", fetchSource);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply)));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(fetchSource).toHaveBeenCalledOnce());
    act(() => { window.dispatchEvent(new Event("startupbot-zalo-scope-changed")); });
    await act(async () => { reply.resolve(Response.json({ source })); });
    expect(host.querySelector("form, blockquote")).toBeNull();
    expect(host.querySelector("button")!.disabled).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it("sends one local-model reply only for the selected source when the owner pilot is enabled", async () => {
  setLocale("vi");
  const sends: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/zalo-official/reply") return Response.json({ source, ownerLocalEligible: true });
    expect(path).toBe("/api/zalo-official/owner-local-reply");
    sends.push(JSON.parse(String(init.body)));
    return Response.json({ status: "acknowledged", receiptId: "local-receipt" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("Tạo và gửi một lần"));
    const field = host.querySelector<HTMLInputElement>("input[type=password]")!;
    field.value = "1:fixture-token";
    await act(async () => {
      field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      expect(field.value).toBe("");
    });
    await vi.waitFor(() => expect(host.textContent).toContain("local-receipt"));
    expect(sends).toEqual([{ token: "1:fixture-token", approvedByOwner: true, grantId: source.grantId, sourceId: source.sourceId }]);
  } finally { await act(async () => root.unmount()); }
});

it("uses an opaque verified QR handle without asking for or sending the token", async () => {
  setLocale("vi");
  const sends: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/zalo-official/reply") return Response.json({ source, ownerLocalEligible: true });
    sends.push(JSON.parse(String(init.body)));
    return Response.json({ status: "acknowledged", receiptId: "receipt" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true, connectionId: "fixture-handle" })));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("Tạo và gửi một lần"));
    expect(host.querySelector("input[type=password]")).toBeNull();
    const button = [...host.querySelectorAll("button")].find(element => element.textContent === "Tạo và gửi một lần")!;
    await act(async () => { button.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(host.textContent).toContain("receipt"));
    expect(sends).toEqual([{ connectionId: "fixture-handle", approvedByOwner: true, grantId: source.grantId, sourceId: source.sourceId }]);
    expect(sends[0]).not.toHaveProperty("token");
  } finally { await act(async () => root.unmount()); }
});

it("keeps a manual draft until the owner clears it before starting a generated reply", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async () => Response.json({ source, ownerLocalEligible: true }));
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("Tạo và gửi một lần"));
    const field = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Bản nháp của tôi");
    await act(async () => { field.dispatchEvent(new Event("input", { bubbles: true })); });
    await vi.waitFor(() => expect(host.textContent).not.toContain("Tạo và gửi một lần"));
    expect(field.value).toBe("Bản nháp của tôi");
  } finally { await act(async () => root.unmount()); }
});

it("does not offer local generation for a different chat", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async () => Response.json({ source }));
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain(source.sourceText));
    expect(host.textContent).not.toContain("Tạo và gửi một lần");
  } finally { await act(async () => root.unmount()); }
});

it("explains a local-model failure without claiming a send was attempted", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async (path: string) => path === "/api/zalo-official/reply" ?
    Response.json({ source, ownerLocalEligible: true }) : Response.json({ status: "draft-unavailable" }));
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("Tạo và gửi một lần"));
    const field = host.querySelector<HTMLInputElement>("input[type=password]")!;
    field.value = "1:fixture-token";
    await act(async () => { field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(host.textContent).toContain("Chưa có tin nào được gửi"));
  } finally { await act(async () => root.unmount()); }
});

it("reports a reply that was already sent while this view was open", async () => {
  setLocale("vi");
  vi.stubGlobal("fetch", async (path: string) => path === "/api/zalo-official/reply" ?
    Response.json({ source, ownerLocalEligible: true }) : Response.json({ status: "already-replied", receiptId: "prior-receipt" }));
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(() => expect(host.textContent).toContain("Tạo và gửi một lần"));
    const field = host.querySelector<HTMLInputElement>("input[type=password]")!;
    field.value = "1:fixture-token";
    await act(async () => { field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(host.textContent).toContain("Không tạo hoặc gửi thêm câu trả lời mới"));
    expect(host.textContent).toContain("prior-receipt");
  } finally { await act(async () => root.unmount()); }
});

it("reports an expired selected source before attempting a generated send", async () => {
  vi.useFakeTimers(); vi.setSystemTime(source.sourceExpires - 30_000); setLocale("vi");
  const request = vi.fn(async () => Response.json({ source, ownerLocalEligible: true }));
  vi.stubGlobal("fetch", request);
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
    await act(async () => { host.querySelector("button")!.click(); });
    const field = host.querySelector<HTMLInputElement>("input[type=password]")!;
    field.value = "1:fixture-token";
    vi.setSystemTime(source.sourceExpires + 1);
    await act(async () => { field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(field.value).toBe("");
    expect(host.textContent).toContain("Nguồn, phê duyệt hoặc quyền giữ lượt gửi đã thay đổi");
    expect(request).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});

it.each([[409, "busy", "Một lượt trả lời khác đang xử lý"], [403, "pilot-unavailable", "Yêu cầu chưa được thực hiện"]] as const)(
  "explains a definitive %s rejection without reporting an unknown delivery", async (status, error, expected) => {
    setLocale("vi");
    vi.stubGlobal("fetch", async (path: string) => path === "/api/zalo-official/reply" ?
      Response.json({ source, ownerLocalEligible: true }) : Response.json({ error }, { status }));
    const host = document.createElement("div"), root = createRoot(host);
    try {
      await act(async () => root.render(createElement(ZaloApprovedReply, { ownerLocalReplyPilot: true })));
      await act(async () => { host.querySelector("button")!.click(); });
      await vi.waitFor(() => expect(host.textContent).toContain("Tạo và gửi một lần"));
      const field = host.querySelector<HTMLInputElement>("input[type=password]")!;
      field.value = "1:fixture-token";
      await act(async () => { field.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      await vi.waitFor(() => expect(host.textContent).toContain(expected));
      expect(host.textContent).not.toContain("Chưa rõ tin đã tới chưa");
    } finally { await act(async () => root.unmount()); }
  },
);

it("uses the shop's session prices in a local owner draft without authorizing a send",async()=>{
  setLocale("vi");
  const calls:string[]=[];
  const incoming={...source,sourceExpires:Date.now()+300000,sourceText:"2 cơm gà, giao 12 Lê Lợi"};
  vi.stubGlobal("fetch",async (_path:string,init:RequestInit)=>{
    calls.push(JSON.parse(String(init.body)).action);
    return Response.json({source:incoming});
  });
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  try {
    await act(async () => root.render(createElement(ZaloApprovedReply,{ownerChat:{...incoming,canSend:true}})));
    await act(async () => { host.querySelectorAll("button")[1].click(); });
    await vi.waitFor(()=>expect(host.querySelector("blockquote")?.textContent).toBe(incoming.sourceText));
    expect(host.querySelector("[data-zalo-quote]")).toBeNull();
    await act(async () => { host.querySelector("summary")!.click(); });
    host.querySelector<HTMLTextAreaElement>("[name=rates]")!.value="Cơm gà 39000";
    host.querySelector<HTMLInputElement>("[name=fee]")!.value="10000";
    await act(async () => { host.querySelector("details form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); });
    await vi.waitFor(()=>expect(host.querySelector("[data-zalo-quote]")?.textContent).toContain("88.000 ₫"));
    expect(host.querySelector("textarea")!.value).toBe("");
    await act(async () => { host.querySelector<HTMLButtonElement>("details button")!.click(); });
    await vi.waitFor(()=>expect(host.querySelector("textarea")!.value).toContain("88.000 ₫"));
    expect(host.querySelector("textarea")!.value).not.toContain("DH001");
    expect(calls).toEqual(["read"]);
    act(() => { window.dispatchEvent(new Event("startupbot-zalo-scope-changed")); });
    expect(host.innerText).not.toContain("12 Lê Lợi");
    expect(host.querySelector("blockquote")).toBeNull();
  } finally {await act(async () => root.unmount());host.remove();}
});
