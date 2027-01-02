import { expect, it, vi } from "vitest";
import { captureHandoff, recordRendererError } from "./smoke-desktop-renderer.mjs";

it("rejects a clipped timestamp before accepting the attachment screenshot", async () => {
  const cdp = vi.fn().mockResolvedValue({ data: "image" });
  const evaluate = vi.fn().mockResolvedValueOnce([false, true, true, true]).mockResolvedValueOnce([true, true, true, true]);
  const input = { cdp, evaluate, until: read => read(), messageId: "inventory", filename: "Kiểm kho 42.txt" };
  await expect(captureHandoff(input)).rejects.toThrow("must fit");
  expect(cdp).not.toHaveBeenCalled();
  await expect(captureHandoff(input)).resolves.toEqual({ data: "image" });
  expect(cdp).toHaveBeenCalledOnce();
});

it("keeps renderer crash and exception locations without messages, paths or arguments", () => {
  const events = [];
  const frame = { url: "file:///private/assets/private.js?private", lineNumber: 42, columnNumber: 17, functionName: "private" };
  recordRendererError(events, { method: "Runtime.exceptionThrown", params: {
    timestamp: 100, exceptionDetails: { ...frame, text: "private", exception: { className: "TypeError", description: "private" }, stackTrace: { callFrames: Array(7).fill(frame) } },
  } });
  recordRendererError(events, { method: "Inspector.targetCrashed" });
  recordRendererError(events, { method: "Runtime.exceptionThrown" });
  expect(events).toHaveLength(3);
  expect(events[0]).toMatchObject({ kind: "exception", at: 100, type: "TypeError", site: { line: 42, column: 17 } });
  expect(events[0].stack).toHaveLength(5);
  expect(events[0].stack[0]).toEqual(events[0].site);
  expect(JSON.stringify(events)).not.toContain("private");
  expect(events[1]).toEqual({ kind: "renderer-crash" });
  expect(events[2].kind).toBe("exception");
});
