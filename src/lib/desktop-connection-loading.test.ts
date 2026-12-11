// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { connectDesktop } from "./desktop-connection";

afterEach(() => {
  vi.doUnmock("@novnc/novnc");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["viewer leaves", "setup expires"])("abandons a pending viewer import when the %s", async (cause) => {
  const viewer = new AbortController();
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  const start = Promise.withResolvers<void>();
  const chunk = Promise.withResolvers<void>();
  const constructed = vi.fn();
  vi.doMock("@novnc/novnc", async () => {
    start.resolve();
    await chunk.promise;
    return { default: class { constructor() { constructed(); } } };
  });

  const pending = connectDesktop(document.createElement("div"), "local/shared", {
    signal: viewer.signal, events: { connected: vi.fn(), disconnected: vi.fn() },
  }).catch((error: unknown) => error);
  try {
    await start.promise;
    expect(timeout).toHaveBeenCalledWith(30_000);
    const controller = cause === "viewer leaves" ? viewer : deadline;
    const reason = new DOMException(cause, cause === "viewer leaves" ? "AbortError" : "TimeoutError");
    controller.abort(reason);
    const nextTask = new Promise((resolve) => setTimeout(() => resolve("still pending"), 0));
    expect(await Promise.race([pending, nextTask])).toBe(reason);
  } finally {
    chunk.resolve();
    await pending;
    await vi.dynamicImportSettled();
  }
  expect(constructed).not.toHaveBeenCalled();
});
