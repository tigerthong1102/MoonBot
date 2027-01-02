import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "vite";
import { expect, it, vi } from "vitest";
import { rendererNotices } from "../bundle-notices.mjs";
import { zaloAssets } from "../zalo-app-assets.ts";

it("ships the unmodified SheetJS reader and its exact license when no renderer module imports xlsx", async () => {
  const { output } = await build({
    configFile: false, publicDir: false, logLevel: "silent",
    plugins: [zaloAssets(), rendererNotices],
    build: { write: false, minify: false, rollupOptions: { input: "src/lib/clipboard-write.ts" } },
  });
  const assets = new Map(output.filter(file => file.type === "asset").map(file => [file.fileName, file.source]));
  const reader = createRequire(import.meta.url).resolve("xlsx/dist/xlsx.full.min.js");
  const license = readFileSync(join(dirname(reader), "LICENSE"), "utf8");
  const digest = createHash("sha256").update(license).digest("hex");
  expect(Buffer.from(assets.get("zalo/sheet-reader.js")).equals(readFileSync(reader))).toBe(true);
  const report = JSON.parse(assets.get("licenses/renderer-components.json"));
  expect(report.components.filter(component => component.name === "xlsx")).toEqual([
    expect.objectContaining({ version: "0.20.3", declaredLicense: "Apache-2.0", files: { LICENSE: digest } }),
  ]);
  expect(report.texts[digest]).toBe(license);
});

it("serves the Zalo panel when Vite adds its dynamic import query", () => {
  const use = vi.fn();
  zaloAssets().configureServer({ middlewares: { use } });
  const [route, serve] = use.mock.calls[0];
  expect(route).toBe("/zalo");
  const res = { setHeader: vi.fn(), end: vi.fn() };
  const next = vi.fn();
  serve({ method: "GET", url: "/zalo-shop-ui.js?import" }, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "application/javascript");
  expect(res.end.mock.calls[0][0].toString()).toContain("installZaloShop");
  serve({ method: "GET", url: "/missing.js?import" }, res, next);
  serve({ method: "POST", url: "/zalo-shop-ui.js?import" }, res, next);
  expect(next).toHaveBeenCalledTimes(2);
  expect(res.end).toHaveBeenCalledOnce();
});
