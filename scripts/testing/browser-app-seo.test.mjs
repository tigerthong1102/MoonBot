import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizePath } from "vite";
import { expect, it } from "vitest";
import createViteConfig from "../../vite.config.ts";

const root = new URL("../../", import.meta.url);

function render(hosted) {
  const config = createViteConfig({ command: "build", mode: "production" });
  const plugin = config.plugins.find(p => p.name === "startupbot-hosted-tab-title");
  plugin.configResolved({ env: hosted ? { VITE_STARTUPBOT_BROWSER_APP: "1" } : {} });
  const assets = new Map();
  plugin.generateBundle.call({ emitFile: ({ fileName, source }) => assets.set(fileName, source) });
  function html(file) {
    const filename = fileURLToPath(new URL(file, root));
    const source = readFileSync(filename, "utf8");
    return plugin.transformIndexHtml(source, { filename: normalizePath(filename) }) ?? source;
  }
  return { assets, index: html("index.html"), rail: html("rail.html") };
}

it("ships the deployed IndexNow proof only for the hosted app", () => {
  const { assets } = render(true);
  const key = "0f48bb483dcd46219cbea3164515e233";
  const proofs = [...assets.keys()].filter(name => /^[a-f0-9]{32}\.txt$/.test(name));
  expect(proofs).toEqual([`${key}.txt`]);
  expect(assets.get(proofs[0])).toBe(key);
  expect(render(false).assets.size).toBe(0);
});

it("limits the opening heading and recovery script to the hosted index", () => {
  const web = render(true);
  const desktop = render(false);
  expect(web.index.match(/<h1\b/g)).toHaveLength(1);
  expect(web.index).toMatch(/<h1\b[^>]*url\(['"]?\/startupbot-icon-192\.png['"]?\)[^>]*>StartupBot<\/h1>/);
  expect(web.index).toContain('<span id="web-opening-status" role="status">Opening the app</span>');
  expect(web.index).toContain('<progress aria-labelledby="web-opening-status"');
  const reloadPath = web.index.match(/<a href="([^"]*)"[^>]*>↻ Reload<\/a>/)?.[1];
  const current = new URL("https://app.startupbot.ai/connect?source=fixture");
  expect(new URL(reloadPath, current).href).toBe(current.href);
  expect(web.index).toContain('src="/startupbot-entry.js"');
  expect(web.assets.get("startupbot-entry.js")).toBe(readFileSync(new URL("cloudflare/browser-app/entry-recovery.js", root), "utf8"));
  expect(web.rail).toBe(readFileSync(new URL("rail.html", root), "utf8"));
  expect(desktop.rail).toBe(web.rail);
  expect(desktop.index).toBe(readFileSync(new URL("index.html", root), "utf8"));
});
