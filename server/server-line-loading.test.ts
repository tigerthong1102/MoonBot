import { expect, it, vi } from "vitest";
import { addServerLinePacks, isServerLine, serverLine } from "./server-lines.ts";

it("defers unused server packs, retries damaged packs and recognizes older notices", () => {
  const key = "server.reports.sent";
  const load = vi.fn(() => ({ [key]: "sample" }));
  const retry = vi.fn(() => ({ [key]: "another" })).mockImplementationOnce(() => { throw Error("fixture"); });
  addServerLinePacks({ xy: load, xz: retry });
  expect(load).not.toHaveBeenCalled();
  expect(serverLine("xy", key)).toBe("sample");
  expect(serverLine("xy", key)).toBe("sample");
  expect(load).toHaveBeenCalledTimes(1);
  expect(retry).not.toHaveBeenCalled();
  expect(serverLine("xz", key)).toBe(serverLine("en", key));
  expect(serverLine("xz", key)).toBe("another");
  expect(isServerLine(key, "another")).toBe(true);
  expect(isServerLine(key, "sample")).toBe(true);
  expect(isServerLine(key, "other")).toBe(false);
});

it("does not permanently forget notices after a transient read failure", () => {
  const key = "server.reports.sent";
  const read = vi.fn(() => ({ [key]: "recovered" })).mockImplementationOnce(() => { throw Error("fixture"); });
  addServerLinePacks({ xx: read });
  expect(isServerLine(key, "recovered")).toBe(false);
  expect(isServerLine(key, "recovered")).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});
