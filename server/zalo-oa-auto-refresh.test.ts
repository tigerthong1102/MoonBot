import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { attachZaloOaAutoRefresh } from "./zalo-oa-auto-refresh.ts";

afterEach(() => vi.useRealTimers());

it("refreshes only due authorizations once and updates only a successfully rotated receiver", async () => {
  vi.useFakeTimers(); vi.setSystemTime(1000000); let enabled = true;
  const credentials = { request: async () => ({ connections: [
    { appId: "1", accountId: "2", expiresAt: Date.now() + 1000 },
    { appId: "3", accountId: "4", expiresAt: Date.now() + 9999999 },
    { appId: "5", accountId: "6", expiresAt: Date.now() + 1000 },
  ] }) } as unknown as ZaloOaDesktopCredentials;
  const refresh = vi.fn(async (appId: string) => appId === "1" ? "rotated" : "outcome-unknown");
  const onRotated = vi.fn(async (_appId: string, _accountId: string, _signal: AbortSignal) => {}), server = createServer();
  attachZaloOaAutoRefresh(server, { enabled: () => enabled, credentials, refresh, onRotated, intervalMs: 1000, leadMs: 10000 });
  server.emit("listening"); await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(onRotated).toHaveBeenCalledTimes(2);
  expect(onRotated.mock.calls.map(call => call[0])).toEqual(["1", "3"]);
  enabled = false; await vi.advanceTimersByTimeAsync(2000); expect(refresh).toHaveBeenCalledTimes(2);
  server.emit("close");
});

it("does not overlap ticks and aborts an active rotation on shutdown", async () => {
  vi.useFakeTimers(); vi.setSystemTime(1000000); let signal: AbortSignal | undefined;
  const credentials = { request: async () => ({ connections: [{ appId: "1", accountId: "2", expiresAt: Date.now() }] }) } as unknown as ZaloOaDesktopCredentials;
  let finish!: (state: string) => void;
  const refresh = vi.fn(async (_a: string, _b: string, current: AbortSignal) => { signal = current; return await new Promise<string>(resolve => { finish = resolve; }); });
  const onRotated = vi.fn(async () => {}), server = createServer();
  attachZaloOaAutoRefresh(server, { enabled: () => true, credentials, refresh, onRotated, intervalMs: 1000 });
  server.emit("listening"); await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(5000); expect(refresh).toHaveBeenCalledTimes(1);
  server.emit("close"); expect(signal?.aborted).toBe(true); finish("rotated");
  await vi.advanceTimersByTimeAsync(1000); expect(onRotated).not.toHaveBeenCalled();
});

it("continues processing other accounts when one fails", async () => {
  vi.useFakeTimers(); vi.setSystemTime(1000000);
  const credentials = { request: async () => ({ connections: [
    { appId: "1", accountId: "2", expiresAt: Date.now() },
    { appId: "3", accountId: "4", expiresAt: Date.now() },
  ] }) } as unknown as ZaloOaDesktopCredentials;
  const refresh = vi.fn(async (appId: string) => { if (appId === "1") throw new Error("unavailable"); return "rotated"; });
  const onRotated = vi.fn(async () => {}), server = createServer();
  attachZaloOaAutoRefresh(server, { enabled: () => true, credentials, refresh, onRotated });
  server.emit("listening"); await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(onRotated).toHaveBeenCalledOnce(); server.emit("close");
});
