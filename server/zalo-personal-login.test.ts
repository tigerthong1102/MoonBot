import { expect, it, vi } from "vitest";
import type { API, QrEvent, Zalo } from "zca-js";
import type { ZaloPersonalDesktopCredentials } from "./zalo-personal-desktop-credentials.ts";
import { createZaloPersonalLogin } from "./zalo-personal-login.ts";

it("aborts provider work when login is cancelled before QR generation", async () => {
  let signal: AbortSignal | undefined;
  const login = createZaloPersonalLogin({ allowed: () => true, credentials: {} as ZaloPersonalDesktopCredentials,
    createClient: value => { signal = value; return { loginQR: async () => await new Promise<never>(() => {}) }; } });
  const id = login.start(); await Promise.resolve();
  expect(signal?.aborted).toBe(false); login.cancel(); expect(signal?.aborted).toBe(true); expect(login.status(id)).toBeUndefined();
});

it("aborts the default SDK's pending provider fetch when cancelled", async () => {
  let captured: AbortSignal | undefined;
  vi.stubGlobal("fetch", vi.fn((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    captured = init?.signal ?? undefined;
    captured?.addEventListener("abort", () => reject(Error("aborted")), { once: true });
  })));
  const login = createZaloPersonalLogin({ allowed: () => true, credentials: {} as ZaloPersonalDesktopCredentials });
  try {
    login.start(); await vi.waitFor(() => expect(captured).toBeDefined());
    login.cancel(); expect(captured?.aborted).toBe(true);
  } finally { login.cancel(); vi.unstubAllGlobals(); }
});

const png = "iVBORw0KGgo=";
const api = { getOwnId: () => "123", getContext: () => ({ imei: "device", userAgent: "agent", language: "vi" }),
  getCookie: () => ({ toJSON: () => ({ cookies: [{ key: "fixture", value: "secret" }] }) }) } as unknown as API;

it("requires an explicit account confirmation before saving the QR session", async () => {
  let complete!: (api: API) => void, qr!: (event: QrEvent) => void;
  const client = { loginQR: (_: undefined, callback: (event: QrEvent) => void) => { qr = callback; return new Promise<API>(resolve => { complete = resolve; }); } } as Pick<Zalo, "loginQR">;
  const request = vi.fn(async (action: string) => action === "get" ? {} : { revision: "77da1211-a213-4de3-a785-ae5d02dd987a" });
  const login = createZaloPersonalLogin({ allowed: () => true, createClient: () => client, credentials: { request } as unknown as ZaloPersonalDesktopCredentials });
  const id = login.start(); await Promise.resolve(); qr({ type: 0, data: { image: png }, actions: { abort: () => {} } });
  expect(login.status(id)).toEqual({ state: "waiting", qr: `data:image/png;base64,${png}` });
  complete(api); await vi.waitFor(() => expect(login.status(id)).toEqual({ state: "review", accountId: "123" }));
  await expect(login.save(id, "999")).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  await login.save(id, "123");
  expect(login.status(id)).toEqual({ state: "saved", accountId: "123" });
  expect(request).toHaveBeenCalledTimes(2); expect(request.mock.calls[1]?.[0]).toBe("put");
  login.cancel();
});

it("does not save a login completed after cancellation", async () => {
  let complete!: (api: API) => void;
  const client = { loginQR: () => new Promise<API>(resolve => { complete = resolve; }) } as Pick<Zalo, "loginQR">;
  const request = vi.fn();
  const login = createZaloPersonalLogin({ allowed: () => true, createClient: () => client, credentials: { request } as unknown as ZaloPersonalDesktopCredentials });
  const id = login.start(); await Promise.resolve(); login.cancel(); complete(api); await Promise.resolve();
  expect(login.status(id)).toBeUndefined(); expect(request).not.toHaveBeenCalled();
});

it.each(["disabled", "aborted"])("rolls back a just-saved session when %s during storage", async reason => {
  let enabled = true, finish!: (value: { revision: string }) => void;
  const client = { loginQR: async () => api } as Pick<Zalo, "loginQR">;
  const request = vi.fn(async (action: string) => {
    if (action === "get") return {};
    if (action === "put") return await new Promise<{ revision: string }>(resolve => { finish = resolve; });
    return {};
  });
  const login = createZaloPersonalLogin({ allowed: () => enabled, createClient: () => client, credentials: { request } as unknown as ZaloPersonalDesktopCredentials });
  const id = login.start(); await vi.waitFor(() => expect(login.status(id)?.state).toBe("review"));
  const controller = new AbortController();
  const saving = login.save(id, "123", controller.signal); await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(login.cancel()).toBe(false);
  if (reason === "disabled") enabled = false; else controller.abort();
  finish({ revision: "77da1211-a213-4de3-a785-ae5d02dd987a" });
  await expect(saving).rejects.toThrow(); expect(request.mock.calls[2]?.[0]).toBe("delete");
  login.cancel();
});

it("rolls back only its own committed revision after an uncertain write", async () => {
  const client = { loginQR: async () => api } as Pick<Zalo, "loginQR">;
  let proposed = "", reads = 0;
  const request = vi.fn(async (action: string, _account: string, _revision?: string | null, _value?: string, revision?: string) => {
    if (action === "get") return ++reads === 1 ? {} : { revision: proposed, credential: "fixture" };
    if (action === "put") { proposed = revision!; throw Error("timeout"); }
    return {};
  });
  const login = createZaloPersonalLogin({ allowed: () => true, createClient: () => client, credentials: { request } as unknown as ZaloPersonalDesktopCredentials });
  const id = login.start(); await vi.waitFor(() => expect(login.status(id)?.state).toBe("review"));
  await expect(login.save(id, "123")).rejects.toThrow();
  expect(request.mock.calls.at(-1)).toEqual(["delete", "123", proposed]);
  expect(login.status(id)?.state).toBe("failed"); login.cancel();
});

it("does not undo another writer after an uncertain save", async () => {
  const client = { loginQR: async () => api } as Pick<Zalo, "loginQR">;
  let reads = 0;
  const request = vi.fn(async (action: string) => {
    if (action === "get") return ++reads === 1 ? {} : { revision: "71ab96cd-b118-4055-9f3f-d8d1b66ee900", credential: "fixture" };
    if (action === "put") throw Error("timeout");
    return {};
  });
  const login = createZaloPersonalLogin({ allowed: () => true, createClient: () => client, credentials: { request } as unknown as ZaloPersonalDesktopCredentials });
  const id = login.start(); await vi.waitFor(() => expect(login.status(id)?.state).toBe("review"));
  await expect(login.save(id, "123")).rejects.toThrow();
  expect(request.mock.calls.map(call => call[0])).toEqual(["get", "put", "get"]); login.cancel();
});

it("keeps the saved account available when inbox erasure fails", async () => {
  const request = vi.fn(async (action: string) => action === "get" ? { revision: "fixture-revision" } : {});
  const onRemoved = vi.fn(() => { throw Error("inbox locked"); });
  const login = createZaloPersonalLogin({ allowed: () => true, credentials: { request } as unknown as ZaloPersonalDesktopCredentials, onRemoved });
  await expect(login.remove("123")).rejects.toThrow();
  expect(request.mock.calls.map(call => call[0])).toEqual(["get"]);
  expect(onRemoved).toHaveBeenCalledOnce();
});
