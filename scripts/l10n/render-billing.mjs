/** Measure Cloud purchase, account and retention components with the built CSS, no network and no account. */
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchChrome } from "../testing/bench-desktop-page.ts";
import registry from "../../shared/localization/registry.json" with { type: "json" };

const [executable, dist, output] = process.argv.slice(2);
if (!executable || !dist) throw Error("Pass Chrome, the Vite output directory and an optional screenshot directory");
if (output) mkdirSync(output, { recursive: true });
const rows = registry.filter(row => row.shipping);
const entry = readFileSync(join(dist, "index.html"), "utf8");
const cssPath = entry.match(/<link rel="stylesheet"[^>]*href="\/([^"]+)"/)[1];
const css = readFileSync(join(dist, cssPath), "utf8").replace(/url\(\/?assets\/([\w.-]+\.woff2)\)/g,
  (_, font) => "url(data:font/woff2;base64," + readFileSync(join(dist, "assets", font)).toString("base64") + ")");
const bundle = await build({
  entryPoints: ["scripts/l10n/billing-scenes.jsx"], bundle: true, platform: "browser", format: "iife",
  alias: { "@": join(process.cwd(), "src") }, jsx: "automatic", write: false,
  // No analytics configuration or optional decorative account avatars in the offline fixture.
  banner: { js: "var fixtureImages = () => ({});" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}", "import.meta.glob": "fixtureImages" },
});
const views = ["choose", "pay", "late", "cancel", "done", "resume", "reset", "code", "replace"];
// The last two runs also exercise rem-based spacing with a larger root.
const screens = [[320, 568, 16], [390, 780, 16], [568, 320, 16], [640, 780, 16], [1024, 800, 16], [320, 568, 20], [568, 320, 20]];
const chrome = await launchChrome(executable);
const failures = [];
let checks = 0;
try {
  const page = await chrome.newPage({ storage: {} });
  await page.send("Network.enable");
  await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const html = '<!DOCTYPE html><html data-skin="daylight"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    css + '</style></head><body><div id="root" style="height:100dvh;overflow-y:auto"></div></body></html>';
  await page.evaluate(`document.open();document.write(${JSON.stringify(html)});document.close()`);
  await page.evaluate(bundle.outputFiles[0].text);
  for (const [width, height, font] of screens) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    for (const row of rows) for (const view of views) {
      const defects = await page.evaluate(`(async () => {
        document.documentElement.style.fontSize = "${font}px";
        document.documentElement.lang = "${row.tag}";
        document.documentElement.dir = "${row.dir}";
        await window.renderScene("${row.id}", "${view}");
        const root = document.querySelector("[role=dialog]") ?? document.getElementById("root");
        const failures = [];
        if (root.scrollWidth > innerWidth + 1) failures.push("page overflow");
        if (root.closest(".ui-scrim") && Number(getComputedStyle(root.closest(".ui-scrim")).opacity) < 1) failures.push("opening transition");
        const night = root.querySelector("[data-night-card]");
        if (night) {
          const art = night.querySelector(":scope > svg");
          const text = night.querySelector(":scope > div");
          if (night.scrollHeight > night.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1) failures.push("hero overflow");
          if (art.getClientRects().length && (night.clientWidth < 760 || text.clientWidth > night.clientWidth * .6 + 1)) failures.push("art behind text");
        }
        const close = root.querySelector(":scope > button[aria-label], [data-dialog-title] button");
        if (close && close.getBoundingClientRect().top < root.getBoundingClientRect().top - 1) failures.push("hidden close button");
        const heading = root.querySelector("#cloud-add-title");
        if (heading && heading.getBoundingClientRect().top < root.getBoundingClientRect().top) failures.push("hidden title");
        const warning = root.querySelector("#cloud-cancel-warning, p[data-autofocus]");
        if (warning && (warning.getBoundingClientRect().top < root.getBoundingClientRect().top || warning.getBoundingClientRect().top > innerHeight - 20)) failures.push("warning above viewport");
        const nodes = root.querySelectorAll("button,textarea,p,h2,li,legend,code,[role=status],[data-dialog-title],[data-setting-row]");
        for (const node of nodes) {
          if (!node.getClientRects().length || node.closest(".sr-only")) continue;
          const name = node.id || node.tagName;
          const box = node.getBoundingClientRect();
          if (box.left < 10 || box.right > innerWidth - 10) failures.push(name + " outside gutter");
          if (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1) failures.push(name + " clipped " + node.className + " " + [node.clientWidth,node.scrollWidth,node.clientHeight,node.scrollHeight].join(","));
          if (innerWidth < 640 && node.matches("button,textarea") && box.height < 44) failures.push(name + " touch height");
          if (node.matches("code") && getComputedStyle(node).direction !== "ltr") failures.push("code direction");
          if (node.matches("[role=status]") && (box.width < 5 || box.height < 5)) failures.push("hidden status");
        }
        if (!nodes.length) failures.push("empty");
        const panel = root.matches("[data-settings-dialog]") ? root.firstElementChild : root;
        const rect = panel.getBoundingClientRect();
        if (rect.top < -1 || rect.bottom > innerHeight + 1) failures.push("unreachable dialog");
        const last = Array.from(root.querySelectorAll("button")).at(-1);
        if (last) {
          const offsets = [];
          for (let p = last.parentElement; p; p = p.parentElement) offsets.push([p,p.scrollTop,p.scrollLeft]);
          last.scrollIntoView({block:"nearest",behavior:"instant"});
          const end = last.getBoundingClientRect();
          if (end.bottom > innerHeight + 1 || end.top < -1) failures.push("unreachable last action");
          for (const [p,top,left] of offsets) p.scrollTo({top,left,behavior:"instant"});
        }
        return failures;
      })()`);
      if (defects.length) failures.push({ width, height, font, locale: row.id, view, defects });
      checks++;
      if (output && width === 320 && font === 16) {
        const { data } = await page.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(output, row.id + "-" + view + ".png"), Buffer.from(data, "base64"));
        if (["cancel", "replace", "late"].includes(view)) {
          const bottom = await page.evaluate(`(() => {
            const root = document.querySelector("[role=dialog]");
            const target = root.querySelector("[role=alert]") ?? Array.from(root.querySelectorAll("button")).at(-1);
            target.scrollIntoView({block:"center",behavior:"instant"});
            const {top,bottom} = target.getBoundingClientRect();
            return top >= 0 && bottom <= innerHeight + 1;
          })()`);
          if (!bottom) failures.push({ width, height, font, locale: row.id, view, defects: ["unreachable warning or confirmation"] });
          const end = await page.send("Page.captureScreenshot", { format: "png" });
          writeFileSync(join(output, row.id + "-" + view + "-end.png"), Buffer.from(end.data, "base64"));
        }
      }
    }
  }
  await page.close();
} finally { await chrome.close(); }
console.log(JSON.stringify({ checks, failures }, null, 2));
if (failures.length || checks !== rows.length * views.length * screens.length) process.exitCode = 1;
