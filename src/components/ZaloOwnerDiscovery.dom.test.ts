// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloOwnerDiscovery } from "./ZaloOwnerDiscovery";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); setLocale("en"); });

it.each(["normal", "lost approval", "lost approval and inspection", "webhook unknown"])("walks the owner through supervised pairing and revocation with %s", async mode => {
  setLocale("vi");
  const sessionId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", pairId = "71ab96cd-b118-4055-9f3f-d8d1b66ee901";
  const grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee902", expires = Date.now() + 100_000, pairExpires = expires - 10_000;
  const calls: string[] = [];
  let paired = false;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body)); calls.push(`${path}:${input.action}`);
    if (input.action === "list") return Response.json({ state: "list", items: paired ? [{ accountId: "bot", grantId, senderId: "owner", conversationId: "chat" }] : [] });
    if (path.endsWith("owner-discovery")) {
      if (input.action === "begin") return Response.json({ state: "pending", id: sessionId, loginUrl: "https://zalo.me/s/fixture", expires });
      if (input.action === "check") return Response.json({ state: "candidate", id: sessionId, accountId: "bot", accountName: "Bot thử", expires });
      if (input.action === "approve") return Response.json({ state: "verified", id: sessionId, accountId: "bot", expires });
      return Response.json({ state: "cancelled" });
    }
    if (input.action === "inspect") {
      if (paired && mode === "lost approval and inspection") throw Error("inspection unavailable");
      return Response.json(paired ? { state: "paired", grantId, senderId: "owner", conversationId: "chat" } : { state: "unconfigured" });
    }
    if (input.action === "revoke") { paired = false; return Response.json({ state: "unconfigured" }); }
    if (input.action === "begin") return Response.json(mode === "webhook unknown" ? { state: "webhook-unknown" } :
      { state: "waiting", id: pairId, code: "STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX", expires: pairExpires });
    if (input.action === "check") return Response.json({ state: "candidate", id: pairId, accountId: "bot", senderId: "owner", conversationId: "chat", expires: pairExpires });
    if (input.action === "approve") {
      paired = true;
      if (mode !== "normal") throw Error("response lost");
      return Response.json({ state: "paired", accountId: "bot", grantId });
    }
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery)));
    await act(async () => {});
    await act(async () => { button("Hiện mã QR").click(); });
    expect(host.querySelector("svg")).not.toBeNull();
    await act(async () => { button("Tôi đã quét mã").click(); });
    expect(host.textContent).toContain("Bot thử (bot)");
    await act(async () => { button("Đúng bot của tôi").click(); });
    expect(button("Tạo mã ghép").disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button("Tạo mã ghép").click(); });
    if (mode === "webhook unknown") {
      expect(host.textContent).toContain("Zalo chưa xác nhận được trạng thái webhook");
      expect(calls.some(call => call.endsWith("owner-pairing:check"))).toBe(false);
      return;
    }
    expect(host.textContent).toContain("STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX");
    await act(async () => { button("Chờ tin từ Zalo").click(); });
    expect(button("Xác nhận ghép chat").disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button("Xác nhận ghép chat").click(); });
    if (mode === "lost approval and inspection") {
      expect(button("Hiện mã QR").disabled).toBe(true);
      await act(async () => { button("Danh sách bot đã ghép").click(); });
    }
    expect(host.textContent).toContain("chỉ chạy khi được bật riêng");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(button("Ngắt ghép chat")).toBeDefined();
    await act(async () => { button("Ngắt ghép chat").click(); });
    expect(host.textContent).toContain("xóa quyền ghép");
    await act(async () => { button("Xác nhận ngắt và xóa").click(); });
    expect(button("Hiện mã QR")).toBeDefined();
    expect(calls.filter(call => call.endsWith(":approve"))).toHaveLength(2);
  } finally { await act(async () => root.unmount()); }
});

it.each(["receipt-unknown", "network", "cancel", "malformed"])("requires checking the chat after an uncertain %s poll", async mode => {
  setLocale("vi");
  const sessionId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", pairId = "71ab96cd-b118-4055-9f3f-d8d1b66ee901";
  const expires = Date.now() + 100_000, pairExpires = expires - 10_000;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (input.action === "list") return Response.json({ state: "list", items: [] });
    if (path.endsWith("owner-discovery")) {
      if (input.action === "begin") return Response.json({ state: "pending", id: sessionId, loginUrl: "https://zalo.me/s/fixture", expires });
      if (input.action === "check") return Response.json({ state: "candidate", id: sessionId, accountId: "bot", expires });
      if (input.action === "approve") return Response.json({ state: "verified", id: sessionId, accountId: "bot", expires });
      return Response.json({ state: "cancelled" });
    }
    if (input.action === "inspect") return Response.json({ state: "unconfigured" });
    if (input.action === "begin") return Response.json({ state: "waiting", id: pairId, code: "STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX", expires: pairExpires });
    if (input.action === "check") {
      if (mode === "network") throw Error("connection dropped");
      if (mode === "cancel") return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(Error("cancelled")), { once: true }));
      if (mode === "malformed") return new Response("{", { status: 200 });
      return Response.json({ state: "receipt-unknown" });
    }
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery)));
    await act(async () => {});
    for (const text of ["Hiện mã QR", "Tôi đã quét mã", "Đúng bot của tôi"]) await act(async () => { button(text).click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button("Tạo mã ghép").click(); });
    await act(async () => { button("Chờ tin từ Zalo").click(); });
    if (mode === "cancel") await act(async () => { button("Ngắt kết nối").click(); });
    expect(host.textContent).toContain("Không rõ Zalo đã chuyển tin thử chưa");
    expect(button("Hiện mã QR").disabled).toBe(true);
    await act(async () => { button("Tôi đã kiểm tra chat").click(); });
    expect(button("Hiện mã QR").disabled).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it("restores a previously paired chat without a provider login", async () => {
  setLocale("vi");
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee902", expires = Date.now() + 100_000;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (path.endsWith("owner-pairing")) return Response.json(input.action === "list" ? { state: "list", items: [{ accountId: "bot", grantId, senderId: "owner", conversationId: "chat" }] } : { state: "paired", grantId, senderId: "owner", conversationId: "chat" });
    if (input.action === "begin") return Response.json({ state: "pending", id, loginUrl: "https://zalo.me/s/fixture", expires });
    if (input.action === "check") return Response.json({ state: "candidate", id, accountId: "bot", expires });
    if (input.action === "approve") return Response.json({ state: "verified", id, accountId: "bot", expires });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery)));
    await act(async () => {});
    expect(host.textContent).toContain("Đã ghép chat thử");
    expect(button("Ngắt ghép chat")).toBeDefined();
  } finally { await act(async () => root.unmount()); }
});

it("does not tell the owner to send until the polling request is dispatched", async () => {
  setLocale("vi");
  const sessionId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", pairId = "71ab96cd-b118-4055-9f3f-d8d1b66ee901";
  const expires = Date.now() + 100_000, pairExpires = expires - 10_000;
  let ready!: (response: Response) => void;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (input.action === "list") return Response.json({ state: "list", items: [] });
    if (path.endsWith("owner-discovery")) {
      if (input.action === "begin") return Response.json({ state: "pending", id: sessionId, loginUrl: "https://zalo.me/s/fixture", expires });
      if (input.action === "check") return Response.json({ state: "candidate", id: sessionId, accountId: "bot", expires });
      if (input.action === "approve") return Response.json({ state: "verified", id: sessionId, accountId: "bot", expires });
      return Response.json({ state: "cancelled" });
    }
    if (input.action === "inspect") return Response.json({ state: "unconfigured" });
    if (input.action === "begin") return Response.json({ state: "waiting", id: pairId, code: "STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX", expires: pairExpires });
    if (input.action === "status") return new Promise<Response>(resolve => { ready = resolve; });
    if (input.action === "check") return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(Error("cancelled")), { once: true }));
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery)));
    await act(async () => {});
    for (const text of ["Hiện mã QR", "Tôi đã quét mã", "Đúng bot của tôi"]) await act(async () => { button(text).click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button("Tạo mã ghép").click(); });
    await act(async () => { button("Chờ tin từ Zalo").click(); });
    expect(host.textContent).toContain("Đang chuẩn bị yêu cầu chờ Zalo");
    expect(host.textContent).not.toContain("Đã gửi yêu cầu chờ");
    expect(host.querySelector("code")).toBeNull();
    await act(async () => { ready(Response.json({ state: "listening", id: pairId })); });
    expect(host.textContent).toContain("Đã gửi yêu cầu chờ");
    expect(host.querySelector("code")?.textContent).toBe("STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX");
    await act(async () => { button("Ngắt kết nối").click(); });
    await act(async () => { button("Tôi đã kiểm tra chat").click(); });
  } finally { await act(async () => root.unmount()); }
});

it("requires inspection to succeed before offering a new pairing", async () => {
  setLocale("vi");
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", expires = Date.now() + 100_000;
  let inspections = 0;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (path.endsWith("owner-pairing")) {
      if (input.action === "list") return Response.json({ state: "list", items: [] });
      if (++inspections === 1) throw Error("offline");
      return Response.json({ state: "unconfigured" });
    }
    if (input.action === "begin") return Response.json({ state: "pending", id, loginUrl: "https://zalo.me/s/fixture", expires });
    if (input.action === "check") return Response.json({ state: "candidate", id, accountId: "bot", expires });
    if (input.action === "approve") return Response.json({ state: "verified", id, accountId: "bot", expires });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text);
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery)));
    await act(async () => {});
    for (const text of ["Hiện mã QR", "Tôi đã quét mã", "Đúng bot của tôi"]) await act(async () => { button(text)!.click(); });
    expect(button("Tạo mã ghép")).toBeUndefined();
    expect(button("Kiểm tra chat đã ghép")).toBeDefined();
    await act(async () => { button("Kiểm tra chat đã ghép")!.click(); });
    expect(button("Tạo mã ghép")?.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it("reconciles a hidden window after an approval response is lost", async () => {
  setLocale("vi");
  const sessionId = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", pairId = "71ab96cd-b118-4055-9f3f-d8d1b66ee901";
  const grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee902", expires = Date.now() + 100_000, pairExpires = expires - 10_000;
  let paired = false, visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (path.endsWith("owner-discovery")) {
      if (input.action === "begin") return Response.json({ state: "pending", id: sessionId, loginUrl: "https://zalo.me/s/fixture", expires });
      if (input.action === "check") return Response.json({ state: "candidate", id: sessionId, accountId: "bot", expires });
      if (input.action === "approve") return Response.json({ state: "verified", id: sessionId, accountId: "bot", expires });
      return Response.json({ state: "cancelled" });
    }
    if (input.action === "list") return Response.json({ state: "list", items: paired ? [{ accountId: "bot", grantId, senderId: "owner", conversationId: "chat" }] : [] });
    if (input.action === "inspect") return Response.json({ state: "unconfigured" });
    if (input.action === "begin") return Response.json({ state: "waiting", id: pairId, code: "STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX", expires: pairExpires });
    if (input.action === "check") return Response.json({ state: "candidate", id: pairId, accountId: "bot", senderId: "owner", conversationId: "chat", expires: pairExpires });
    if (input.action === "approve") {
      paired = true;
      return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(Error("cancelled")), { once: true }));
    }
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery))); await act(async () => {});
    for (const text of ["Hiện mã QR", "Tôi đã quét mã", "Đúng bot của tôi"]) await act(async () => { button(text).click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button("Tạo mã ghép").click(); });
    await act(async () => { button("Chờ tin từ Zalo").click(); });
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await act(async () => { button("Xác nhận ghép chat").click(); });
    await act(async () => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); });
    expect(button("Hiện mã QR").disabled).toBe(true);
    await act(async () => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); });
    expect(host.textContent).toContain("Đã ghép chat thử");
  } finally { await act(async () => root.unmount()); }
});

it("retains an uncertain-poll warning when Settings is reopened", async () => {
  setLocale("vi");
  const values = new Map<string, string>([["startupbot-zalo-poll-warning", "1"]]);
  const previous = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
  } });
  vi.stubGlobal("fetch", async () => Response.json({ state: "list", items: [] }));
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery))); await act(async () => {});
    expect(button("Hiện mã QR").disabled).toBe(true);
    await act(async () => { button("Tôi đã kiểm tra chat").click(); });
    expect(button("Hiện mã QR").disabled).toBe(false);
    expect(window.localStorage.getItem("startupbot-zalo-poll-warning")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    if (previous) Object.defineProperty(window, "localStorage", previous); else Reflect.deleteProperty(window, "localStorage");
  }
});

it("cancels a QR request if the window is hidden before its response", async () => {
  setLocale("vi");
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", expires = Date.now() + 100_000;
  let respond!: (response: Response) => void, visibility: DocumentVisibilityState = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (input.action === "list") return Response.json({ state: "list", items: [] });
    if (input.action === "begin") return new Promise<Response>(resolve => { respond = resolve; });
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text)!;
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery))); await act(async () => {});
    await act(async () => { button("Hiện mã QR").click(); });
    await act(async () => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { respond(Response.json({ state: "pending", id, loginUrl: "https://zalo.me/s/fixture", expires })); });
    expect(host.querySelector("svg")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it.each(["lost", "malformed"])("keeps erasure pending after a %s response until cleanup is confirmed", async mode => {
  setLocale("vi");
  const grants = [
    { accountId: "bot-a", grantId: "71ab96cd-b118-4055-9f3f-d8d1b66ee901", senderId: "owner-a", conversationId: "chat-a" },
    { accountId: "bot-b", grantId: "71ab96cd-b118-4055-9f3f-d8d1b66ee902", senderId: "owner-b", conversationId: "chat-b" },
  ];
  let attempts = 0;
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const input = JSON.parse(String(init.body));
    if (input.action === "list") return Response.json({ state: "list", items: grants });
    if (input.action === "inspect") return Response.json(grants.some(item => item.accountId === input.accountId) ? { state: "paired" } : { state: "unconfigured" });
    if (input.action === "revoke") {
      const index = grants.findIndex(item => item.grantId === input.grantId);
      if (index >= 0) grants.splice(index, 1);
      if (attempts++) return Response.json({ state: "unconfigured" });
      if (mode === "malformed") return new Response("{", { status: 200 });
      throw Error("response lost");
    }
    return Response.json({ state: "cancelled" });
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(element => element.textContent === text);
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery))); await act(async () => {});
    await act(async () => { button("bot-a")!.click(); });
    await act(async () => { button("Ngắt ghép chat")!.click(); });
    expect(button("Xác nhận ngắt và xóa")).toBeDefined();
    await act(async () => { button("Danh sách bot đã ghép")!.click(); });
    await act(async () => { button("bot-b")!.click(); });
    expect(button("Xác nhận ngắt và xóa")).toBeUndefined();
    await act(async () => { button("Ngắt ghép chat")!.click(); });
    await act(async () => { button("Xác nhận ngắt và xóa")!.click(); });
    expect(host.textContent).toContain("chat-b");
    expect(host.textContent).toContain("Không hoàn tất được bước này");
    await act(async () => { button("Xác nhận ngắt và xóa")!.click(); });
    expect(host.textContent).toContain("chat-a");
    expect(host.textContent).not.toContain("chat-b");
    expect(grants).toHaveLength(1);
  } finally { await act(async () => root.unmount()); }
});

it("connects a dedicated Bot token once, waits after consent and reviews a single reply without entering it again", async () => {
  setLocale("vi");
  const id = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", pairId = "71ab96cd-b118-4055-9f3f-d8d1b66ee901";
  const grantId = "71ab96cd-b118-4055-9f3f-d8d1b66ee902", expires = Date.now() + 100_000;
  const calls: Record<string, unknown>[] = [];
  const source = { grantId, accountId: "bot", senderId: "123", conversationId: "456", sourceId: "first",
    sourceText: "Xin chào", sourceTime: Date.now(), sourceExpires: expires, accountHeld: false };
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); calls.push(body);
    if (path.endsWith("owner-discovery")) {
      if (body.action === "connect") return Response.json({ state: "candidate", id, accountId: "bot", accountName: "Bot thử", expires });
      if (body.action === "approve") return Response.json({ state: "verified", id, accountId: "bot", expires });
      return Response.json({ state: "cancelled" });
    }
    if (path.endsWith("owner-pairing")) {
      if (body.action === "list") return Response.json({ state: "list", items: [] });
      if (body.action === "inspect") return Response.json({ state: "unconfigured" });
      if (body.action === "begin") return Response.json({ state: "waiting", id: pairId, code: "STARTUPBOT-ABCDEFGHIJKLMNOPQRSTUVWX", expires });
      if (body.action === "check") return Response.json({ state: "candidate", id: pairId, accountId: "bot", senderId: "123", conversationId: "456", expires });
      if (body.action === "approve") return Response.json({ state: "paired", accountId: "bot", grantId, credentialStored: true });
    }
    if (path.endsWith("owner-chat")) {
      if (body.action === "listen") return Response.json({ state: "persisted", source });
      if (body.action === "preview") return Response.json({ source, text: body.text, actionId: "fixture", digest: "proof", expires });
      if (body.action === "send") return Response.json({ status: "acknowledged", receiptId: "saved-receipt" });
    }
    throw Error("unexpected operation");
  });
  const host = document.createElement("div"), root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
  const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  const consent = () => act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  try {
    await act(async () => root.render(createElement(ZaloOwnerDiscovery, { approvedSendPilot: true })));
    await act(async () => {});
    const field = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    field.value = "123:fake"; await submit();
    expect(field.value).toBe("");
    expect(button("Đúng bot của tôi").disabled).toBe(true);
    expect(calls.map(body => body.action)).toEqual(["list", "connect"]);
    await consent();
    await act(async () => { button("Đúng bot của tôi").click(); });
    expect(button("Xác nhận ghép chat").disabled).toBe(true);
    expect(host.textContent).toContain("Người gửi: 123");
    await consent();
    await act(async () => { button("Xác nhận ghép chat").click(); });
    expect(calls.some(body => body.action === "listen")).toBe(false);
    await act(async () => { button("Chờ một tin mới").click(); });
    expect(host.textContent).toContain("Xin chào");
    const area = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "Đã nhận");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    expect(host.querySelector("pre")?.textContent).toBe("Đã nhận");
    expect(host.querySelector('input[type="password"]')).toBeNull();
    expect(calls.some(body => body.action === "send")).toBe(false);
    await submit();
    expect(host.textContent).toContain("saved-receipt");
    expect(calls.filter(body => body.token)).toHaveLength(1);
    expect(calls.at(-1)).toEqual({ action: "send", approvedByOwner: true, accountId: "bot", grantId,
      sourceId: "first", text: "Đã nhận", actionId: "fixture", digest: "proof" });
  } finally { await act(async () => root.unmount()); }
});
