import { expect, it, vi } from "vitest";
import { zaloAssets } from "../zalo-app-assets.ts";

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
