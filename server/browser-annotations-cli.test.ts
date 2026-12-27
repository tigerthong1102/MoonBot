import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { parseArgs } from "./cli.ts";
import { readAnnotations } from "./browser-annotations-cli.ts";

const page = {
  kind: "browser", what: "element", pageUrl: "https://shop.test", title: "",
  viewport: { width: 390, height: 844 }, rect: { x: 0, y: 1, width: 30, height: 40 },
  element: { tag: "button", role: "button", selector: "#pay", text: "Total", html: "" },
};
const json = (p: typeof page & { anchor?: string; picture?: string } = page) => JSON.stringify({
  format: "startupbot.annotations.v1", notes: [{ comment: "Chỉnh giá\n✅", untrustedPage: p }],
});

it("only parses the explicit tab annotations action and reads a bounded UTF-8 snapshot", async () => {
  expect(parseArgs(["browser", "tab", "annotations"], {})).toMatchObject({ browserAction: "annotations" });
  expect(parseArgs(["browser", "tab", "annotations", "install"], {})).toHaveProperty("error");
  const io = { log: vi.fn(), error: vi.fn() };
  const data = Buffer.from(json({ ...page, title: "\u001b[31m\u202e" }));
  expect(await readAnnotations(io, Readable.from([data.subarray(0, 2), data.subarray(2)]))).toBe(0);
  const out = io.log.mock.calls[0]![0];
  expect(out).not.toContain("\u001b");
  expect(out).not.toContain("\u202e");
  expect(JSON.parse(out)).toEqual(JSON.parse(data.toString()));
  expect(io.error).not.toHaveBeenCalled();
});

it("rejects private handles, URLs with parameters, oversized and malformed input without echoing it", async () => {
  for (const source of [
    json({ ...page, pageUrl: "https://shop.test/?token=private" }),
    json({ ...page, pageUrl: "private" }), json({ ...page, anchor: "private" }),
    json({ ...page, picture: "private.png" }), "private".repeat(80000), "{private",
  ]) {
    const io = { log: vi.fn(), error: vi.fn() };
    expect(await readAnnotations(io, Readable.from([Buffer.from(source)]))).toBe(1);
    expect(io.log).not.toHaveBeenCalled();
    expect(io.error).toHaveBeenCalledTimes(1);
    expect(io.error.mock.calls[0]![0]).not.toContain("private");
  }
});
