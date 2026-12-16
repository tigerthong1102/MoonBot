/** Measure real account and consent components with the built CSS, no network and no account. */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
const temp = mkdtempSync(join(tmpdir(), "l10n-scenes-"));
let screens;
try {
  const outfile = join(temp, "screens.cjs");
  await build({
    stdin: { loader: "jsx", resolveDir: process.cwd(), contents: `
      import { renderToStaticMarkup as render } from "react-dom/server";
      import { loadLocale } from "@/lib/i18n";
      import { SignInScreen } from "@/components/cloud-buy/SignInScreen";
      import { LocalComputerAutoWarning } from "@/components/LocalComputerAutoWarning";
      async function screens() {
        const scenes = {};
        const email = "very.long.address.for.an.account@devices.example.invalid";
        for (const code of ${JSON.stringify(rows.map(row => row.id))}) {
          if (await loadLocale(code) !== code) throw Error("Locale mismatch " + code);
          scenes[code] = { auto: render(<LocalComputerAutoWarning open />) };
          for (const problem of ["saved", "connecting", "sso", "expired"]) {
            const phase = {step: problem === "expired" ? "code" : "email", problem, email, intent: true, signupOpen: false};
            scenes[code][problem] = render(<SignInScreen phase={phase} now={0} email={email} code="" onReset={() => {}} onCancelBrowser={() => {}} />);
          }
        }
        process.stdout.write(JSON.stringify(scenes));
      }
      screens();
    ` },
    alias: { "@": join(process.cwd(), "src") },
    bundle: true, platform: "node", format: "cjs", outfile, jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  screens = JSON.parse(execFileSync(process.execPath, [outfile], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }));
} finally {
  rmSync(temp, { recursive: true, force: true });
}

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
  for (const [width, height] of [[320, 568], [390, 780], [568, 320], [640, 780]]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    for (const row of rows) for (const [view, screen] of Object.entries(screens[row.id])) {
      const defects = await page.evaluate(`(async () => {
        document.documentElement.lang = "${row.tag}";
        document.documentElement.dir = "${row.dir}";
        const root = document.getElementById("root");
        root.innerHTML = ${JSON.stringify(screen)};
        await document.fonts.ready;
        const failures = [];
        if (root.scrollWidth > innerWidth + 1) failures.push("page overflow");
        for (const node of root.querySelectorAll("button,input,p,h2,[role=dialog]")) {
          const name = node.id || node.tagName;
          const box = node.getBoundingClientRect();
          if (box.left < 10 || box.right > innerWidth - 10) failures.push(name + " outside gutter");
          if (!node.matches("input") && (node.scrollWidth > node.clientWidth + 1 ||
              (!node.matches("[role=dialog]") && node.scrollHeight > node.clientHeight + 1))) failures.push(name + " clipped");
          if (node.matches("[role=dialog]") && (box.top < 0 || box.bottom > innerHeight)) failures.push("unreachable dialog");
          if (innerWidth < 640 && node.matches("input,button") && box.height < 44) failures.push(name + " touch height");
          if (node.matches("input") && getComputedStyle(node).direction !== "ltr") failures.push("input direction");
        }
        root.querySelector("#cloud-add-problem")?.scrollIntoView({block:"center"});
        return failures;
      })()`);
      if (defects.length) failures.push({ width, locale: row.id, view, defects });
      checks++;
      if (output && width === 320 && (defects.length || ["auto", "saved", "connecting"].includes(view))) {
        const { data } = await page.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(output, row.id + "-" + view + ".png"), Buffer.from(data, "base64"));
      }
    }
  }
  await page.close();
} finally { await chrome.close(); }
console.log(JSON.stringify({ checks, failures }, null, 2));
if (failures.length || checks !== rows.length * 20) process.exitCode = 1;
