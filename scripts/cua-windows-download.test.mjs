import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { downloadWindowsDriver } from "./cua-windows-download.mjs";

const url = "https://example.invalid/driver.zip";
const bytes = Buffer.from("release");
const digest = createHash("sha256").update(bytes).digest("hex");
const stall = signal => new Promise((_, reject) => {
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});
afterEach(() => vi.useRealTimers());

it.each(["headers", "body"])("restarts a stalled %s transfer once and discards partial bytes", async phase => {
  vi.useFakeTimers();
  const log = vi.fn();
  const request = vi.fn().mockImplementationOnce(async (_, { signal }) => {
    if (phase === "headers") return stall(signal);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from("discarded"));
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    }));
  }).mockImplementation(async () => new Response(bytes));
  const controller = new AbortController();
  const pending = downloadWindowsDriver(url, digest, { request, log, deadline: controller.signal });
  const result = pending.catch(error => error);
  await vi.advanceTimersByTimeAsync(30_000);
  controller.abort();
  expect(await result).toEqual(bytes);
  expect(request).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("retains the original deadline during the second request", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const request = vi.fn((_, { signal }) => stall(signal));
  const pending = downloadWindowsDriver(url, digest, { request, deadline: controller.signal, log: vi.fn() });
  const check = expect(pending).rejects.toThrow("total deadline");
  await vi.advanceTimersByTimeAsync(30_000);
  controller.abort(new Error("total deadline"));
  await check;
  expect(request).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["checksum", () => new Response("bad")],
  ["HTTP 504", () => new Response(null, { status: 504 })],
  ["certificate", () => { throw new Error("certificate"); }],
  ["TimeoutError", () => { throw new Error("TimeoutError"); }],
])("does not retry %s failures", async (reason, result) => {
  const request = vi.fn(result);
  await expect(downloadWindowsDriver(url, digest, { request })).rejects.toThrow(reason);
  expect(request).toHaveBeenCalledOnce();
});

it("lets an active download continue past the idle threshold", async () => {
  vi.useFakeTimers();
  const request = vi.fn(async (_, { signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      setTimeout(() => controller.enqueue(bytes.subarray(0, 3)), 20_000);
      setTimeout(() => {
        controller.enqueue(bytes.subarray(3));
        controller.close();
      }, 40_000);
    },
  })));
  const pending = downloadWindowsDriver(url, digest, { request });
  await vi.advanceTimersByTimeAsync(40_000);
  expect(await pending).toEqual(bytes);
  expect(request).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("checks the second download against the original checksum", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementationOnce((_, { signal }) => stall(signal))
    .mockImplementation(async () => new Response("corrupt"));
  const result = downloadWindowsDriver(url, digest, { request, log: vi.fn() }).catch(error => error);
  await vi.advanceTimersByTimeAsync(30_000);
  expect((await result).message).toMatch(/checksum mismatch/);
  expect(request).toHaveBeenCalledTimes(2);
});
