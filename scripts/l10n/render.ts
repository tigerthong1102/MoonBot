/** Render the account window offline in a disposable Chrome profile, with a synthetic bridge. */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { launchChrome, type Page } from "../testing/bench-desktop-page.ts";
import { inboxSkinCSS } from "../../cloudflare/control-plane/inbox/skin-css.mjs";
import registry from "../../shared/localization/registry.json" with { type: "json" };

const [executable, output] = process.argv.slice(2);
if (!executable) throw Error("Pass a Chrome executable and an optional screenshot directory");
if (output) mkdirSync(output, { recursive: true });
const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const styles = inboxSkinCSS(read("src/styles.css"));
const fallback = JSON.parse(read("src/locales/en.json"));
const checks: { locale: string; width: number; stage: string; defects: string[] }[] = [];
const chrome = await launchChrome(executable);

async function measure(page: Page, locale: string, width: number, stage: string, direction: string) {
  const defects = await page.evaluate<string[]>(`(async () => {
    await document.fonts.ready;
    const failures = [];
    const login = document.getElementById("login");
    if (document.documentElement.dir !== ${JSON.stringify(direction)}) failures.push("wrong direction");
    if (document.documentElement.scrollWidth > innerWidth + 1 || login.scrollWidth > login.clientWidth + 1)
      failures.push("horizontal scroll");
    if (Math.abs(login.getBoundingClientRect().left * 2 + login.offsetWidth - innerWidth) > 2)
      failures.push("unequal margins");
    for (const node of login.querySelectorAll("label,h1,p,strong,button,input:not([type=checkbox])")) {
      if (node.offsetWidth === 0) continue;
      const box = node.getBoundingClientRect();
      const name = node.id || node.tagName;
      if (box.left < 12 || box.right > innerWidth - 12) failures.push(name + " outside gutter");
      if (node.matches("input")) {
        if (getComputedStyle(node).direction !== "ltr") failures.push(name + " direction");
      } else if (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1)
        failures.push(name + " clipped");
      if (node.matches("button") && box.height < 44) failures.push(name + " target");
    }
    return failures;
  })()`);
  checks.push({ locale, width, stage, defects });
  if (output && width === 320 && stage === "device") {
    const { data } = await page.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(output, locale + ".png"), Buffer.from(String(data), "base64"));
  }
}

try {
  for (const row of registry) {
    const staged = "localization/staging/" + row.id + ".json";
    if (!row.shipping && !existsSync(new URL(staged, root))) continue;
    const strings = row.shipping ? JSON.parse(read("src/locales/" + row.id + ".json")) : JSON.parse(read(staged)).desktop;
    const labels = Object.fromEntries(Object.entries({ ...fallback, ...strings })
      .filter(([key]) => key.startsWith("native.accountChat."))
      .map(([key, text]) => [key.slice("native.accountChat.".length), text]));
    const info = { language: row.tag, host: "mobile.example.invalid", labels, styles, maxMessageBytes: 1024, skin: "daylight" };
    const page = await chrome.newPage({ storage: {} });
    try {
      await page.send("Network.enable");
      await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `window.account = {listen() {}, async request(op) {
          if (op === "info") return ${JSON.stringify(info)};
          if (op === "device") return {code:"1234-5678"};
          if (op === "code") return {};
          throw Error("unexpected operation");
        }};`,
      });
      await page.send("Page.navigate", { url: new URL("electron/mobile-chat/index.html", root).href });
      if (!await page.waitFor("document.querySelector('#login')?.hidden === false", 8000)) throw Error(row.id + " not ready");
      for (const width of [320, 390, 800]) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: width === 320 ? 568 : 844, deviceScaleFactor: 1, mobile: false });
        await measure(page, row.id, width, "login", row.dir);
        for (const [stage, button] of [["device", "loginButton"], ["otp", "legacyCode"]] as const) {
          await page.evaluate(`document.getElementById('email').value = "very.long.example.address.for.layout@mobile.example.invalid";
            document.getElementById('${button}').click();`);
          if (!await page.waitFor("!document.getElementById('verify').hidden && !document.getElementById('change').disabled", 1500))
            throw Error(row.id + " " + stage);
          await measure(page, row.id, width, stage, row.dir);
          await page.evaluate("document.getElementById('change').click()");
        }
      }
    } finally { await page.close(); }
  }
} finally { await chrome.close(); }

const failures = checks.filter(check => check.defects.length);
console.log(JSON.stringify({ checks: checks.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
