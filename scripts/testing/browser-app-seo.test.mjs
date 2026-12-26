import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
    return plugin.transformIndexHtml(source, { filename }) ?? source;
  }
  return { assets, index: html("index.html"), rail: html("rail.html") };
}

it("ships a matching IndexNow proof and a heading only for the hosted app", () => {
  const web = render(true);
  const desktop = render(false);
  const proofs = [...web.assets.keys()].filter(name => /^[a-f0-9]{32}\.txt$/.test(name));
  expect(proofs).toHaveLength(1);
  expect(web.assets.get(proofs[0])).toBe(proofs[0].slice(0, -4));
  expect(web.index.match(/<h1\b/g)).toHaveLength(1);
  expect(web.index).toMatch(/<h1\b[^>]*>StartupBot<\/h1>/);
  expect(web.assets.has("startupbot-entry.js")).toBe(true);
  expect(web.rail).toBe(desktop.rail);
  expect(desktop.assets.size).toBe(0);
  expect(desktop.index).not.toContain("web-opening");
});
