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

it("keeps the failing step and sanitized cause locations when React wraps a renderer error", async () => {
  const description = "TypeError: private\n    at prepare (http://localhost/assets/private-name.js:43:18)\n    at private.js:1:1";
  const cdp = vi.fn().mockResolvedValue({result: [
    { name: "message", value: { value: "private" } },
    { name: "cause", value: { subtype: "error", className: "TypeError", description } },
  ]});
  const events = [];
  const message = { method: "Runtime.exceptionThrown", params: { exceptionDetails: {
    exception: { className: "Error", objectId: "private" },
  } } };
  const read = recordRendererError(events, message, cdp, "smoke-internal-desktop.mjs:225:7");
  expect(events).toHaveLength(1);
  await read;
  expect(events[0]).toMatchObject({ kind: "exception", step: "smoke-internal-desktop.mjs:225:7",
    cause: { type: "TypeError", stack: [{ asset: expect.stringMatching(/^[a-f0-9]{12}$/), line: 42, column: 17 }] } });
  expect(JSON.stringify(events)).not.toContain("private");
  cdp.mockRejectedValueOnce(new Error("private disconnect"));
  await recordRendererError(events, message, cdp, "private");
  expect(events[1]).toMatchObject({ kind: "exception", causeUnavailable: true });
  expect(JSON.stringify(events)).not.toContain("private");
});
