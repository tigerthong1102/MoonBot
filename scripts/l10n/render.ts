/** Render the account window offline in a disposable Chrome profile, with a synthetic bridge. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { build } from "esbuild";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { removeTempDir } from "../../server/testing/cleanup.ts";
import { launchChrome, type Page } from "../testing/bench-desktop-page.ts";
import { inboxSkinCSS } from "../../cloudflare/control-plane/inbox/skin-css.mjs";
import registry from "../../shared/localization/registry.json" with { type: "json" };

const [executable, output] = process.argv.slice(2);
if (!executable) throw Error("Pass a Chrome executable and an optional screenshot directory");
if (output) mkdirSync(output, { recursive: true });
const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
// A file URL cannot import other ES modules in Chrome. Load the bundled entry
// as a classic deferred script in a disposable copy of the account window.
const script = await build({
  entryPoints: [fileURLToPath(new URL("electron/mobile-chat/account.js", root))],
  bundle: true, platform: "browser", format: "iife", write: false,
});
const styles = inboxSkinCSS(read("src/styles.css"));
const english = JSON.parse(read("src/locales/en.json"));
const accountKeys = Object.keys(english).filter(key => key.startsWith("native.accountChat."));
const viewports = [[320, 568], [390, 844], [568, 320], [667, 375], [800, 844]] as const;
const checks: { locale: string; width: number; stage: string; defects: string[] }[] = [];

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

async function checkNotice(page: Page, locale: string, stage: string, label: string) {
  if (!await page.waitFor(`document.getElementById("status").textContent === ${JSON.stringify(label)}`, 2000))
    throw Error(locale + " incorrect notice for " + stage);
  for (const [width, height] of viewports) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const defects = await page.evaluate<string[]>(`(async () => {
      const get = id => document.getElementById(id);
      const failures = [];
      const notice = get("status");
      if (notice.scrollWidth > notice.clientWidth + 1 || notice.scrollHeight > notice.clientHeight + 1)
        failures.push("clipped status");
      if (notice.getBoundingClientRect().bottom > innerHeight || document.documentElement.scrollWidth > innerWidth + 1)
        failures.push("notice overflow");
      if ("${stage}" === "expired") {
        if (get("login") || get("prompt") || !get("logout").hidden) failures.push("stale session controls");
      } else if ("${stage}" === "devicePending") {
        if (get("loginButton").disabled || get("saving").offsetHeight === 0 ||
            get("loginButton").getAttribute("aria-describedby") !== "saving") failures.push("approval retry");
      } else {
        if (get("prompt").value !== "draft" || get("send").disabled) failures.push("lost retry");
        const action = get("send");
        if (action.getBoundingClientRect().bottom > innerHeight + 1) failures.push("retry offscreen");
        if ("${stage}" === "budget" && innerWidth === 320) {
          for (const skin of ["midnight", "daylight"]) {
            document.documentElement.dataset.skin = skin;
            const style = getComputedStyle(action);
            void style.backgroundColor;
            for (const animation of document.getAnimations()) animation.finish();
            const probe = document.createElement("span");
            probe.style.color = "var(--color-ink)";
            probe.style.backgroundColor = "var(--color-app)";
            document.body.append(probe);
            const palette = getComputedStyle(probe);
            if (style.color !== palette.backgroundColor || style.backgroundColor !== palette.color)
              failures.push(skin + " primary colors");
            probe.remove();
          }
        }
        if (get("history").clientHeight < 60) failures.push("no visible transcript");
      }
      return failures;
    })()`);
    checks.push({ locale, width, stage, defects });
    if (output && width === 320 && (defects.length || stage === "budget")) {
      const { data } = await page.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(output, locale + "-" + stage + ".png"), Buffer.from(String(data), "base64"));
    }
  }
}

async function chat(page: Page, locale: string, direction: string, labels: Record<string, string>) {
  await page.evaluate(`document.getElementById("email").value = "reader@example.invalid";
    document.getElementById("loginButton").click();`);
  if (!await page.waitFor("!document.getElementById('verify').hidden && document.getElementById('saving').offsetHeight > 0", 2000))
    throw Error(locale + " missing account storage notice");
  await page.evaluate(`document.getElementById("loginButton").click();`);
  await checkNotice(page, locale, "devicePending", labels.devicePending);
  await page.evaluate(`document.getElementById("loginButton").click()`);
  if (!await page.waitFor("document.querySelectorAll('article').length === 3", 2000)) throw Error(locale + " chat not ready");
  for (const [width, height] of viewports) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const defects = await page.evaluate<string[]>(`(async () => {
      await document.fonts.ready;
      const failures = [];
      const get = id => document.getElementById(id);
      const rtl = document.documentElement.dir === "rtl";
      if (document.documentElement.dir !== ${JSON.stringify(direction)}) failures.push("chat direction");
      const user = [...document.querySelectorAll("article.user")];
      const turns = get("transcript").getBoundingClientRect();
      for (const bubble of user) {
        const box = bubble.getBoundingClientRect();
        if (Math.abs(rtl ? turns.left - box.left : turns.right - box.right) > 2) failures.push("message alignment");
      }
      if (document.documentElement.scrollWidth > innerWidth + 1) failures.push("horizontal scroll");
      if (get("history").clientHeight < 60) failures.push("no room to read");
      for (const node of document.querySelectorAll("header button,nav button,#threads,#prompt,#preferences,#send,#older,article")) {
        const box = node.getBoundingClientRect();
        if (node.closest("[hidden]")) continue;
        const key = node.id || node.tagName;
        if (box.left < 8 || box.right > innerWidth - 8) failures.push(key + " gutter");
        if (node.matches("button") && box.height < 44) failures.push(key + " touch");
        if (node.matches("button,article") && node.scrollWidth > node.clientWidth + 1) failures.push(key + " overflow");
        if (node.matches("button") && node.scrollHeight > node.clientHeight + 1) failures.push(key + " height");
      }
      if (get("send").getBoundingClientRect().bottom > innerHeight + 1) failures.push("send offscreen");
      if (get("prompt").clientWidth < 96) failures.push("composer too narrow");
      if (get("consent").checked || !get("send").disabled) failures.push("consent state");
      const target = node => {
        if (node.offsetWidth < 44 || node.offsetHeight < 44) failures.push(node.id + " target");
      };
      target(get("send"));
      target(get("toolsTitle"));
      if (!get("toolsTitle").textContent.trim() || !get("stopTurn").textContent.trim() ||
          !get("preferences").getAttribute("aria-label")?.trim()) failures.push("missing account control");
      get("preferences").click();
      target(get("sharing"));
      const terms = get("terms");
      const box = terms.getBoundingClientRect();
      if (!terms.textContent || !box.width || !box.height || box.left < 8 || box.right > innerWidth - 8) failures.push("terms gutter");
      if (terms.scrollWidth > terms.clientWidth + 1 || terms.scrollHeight > terms.clientHeight + 1)
        failures.push("terms overflow");
      get("preferences").click();
      if (!get("sharing").hidden || get("consent").checked) failures.push("consent changed");
      if (!get("stopTurn").hidden) failures.push("unexpected stop control");
      return failures;
    })()`);
    checks.push({ locale, width, stage: "chat", defects });
    if (output && width === 320) {
      const { data } = await page.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(output, locale + "-chat.png"), Buffer.from(String(data), "base64"));
    }
  }
  await page.evaluate(`const draft = document.getElementById("prompt");
    draft.value = "draft"; draft.dispatchEvent(new Event("input"));
    document.getElementById("create").click();`);
  if (!await page.waitFor("document.getElementById('threads').value === 'second' && document.getElementById('prompt').value === ''", 2000))
    throw Error(locale + " new conversation");
  for (const [width, height] of viewports) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const defects = await page.evaluate<string[]>(`(() => {
      const get = id => document.getElementById(id);
      const failures = [];
      if (get("stopTurn").disabled || !get("stopTurn").textContent || !get("send").disabled) failures.push("busy controls");
      for (const node of [get("stopTurn"), get("send")]) {
        if (node.offsetWidth < 44 || node.offsetHeight < 44) failures.push(node.id + " target");
        if (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1) failures.push(node.id + " overflow");
      }
      if (get("prompt").clientWidth < 96) failures.push("busy composer too narrow");
      if (get("compose").scrollWidth > get("compose").clientWidth + 1 || get("compose").getBoundingClientRect().bottom > innerHeight + 1)
        failures.push("busy overflow");
      return failures;
    })()`);
    checks.push({ locale, width, stage: "busy", defects });
  }
  await page.evaluate(`document.getElementById("threads").value = "first";
    document.getElementById("threads").dispatchEvent(new Event("change"));`);
  if (!await page.waitFor("document.getElementById('prompt').value === 'draft'", 2000)) throw Error(locale + " draft lost");
  const dialog = await page.evaluate<string>(`(() => {
    let message = "";
    window.confirm = text => { message = text; return false; };
    document.getElementById("logout").click();
    return message;
  })()`);
  if (dialog !== labels.confirm) throw Error(locale + " incorrect logout confirmation");
  await page.evaluate(`(() => {
    const get = id => document.getElementById(id);
    if (!get("sharing").hidden || get("consent").checked || !get("send").disabled)
      throw Error("Restoring a draft must keep sharing closed and off");
    get("preferences").click();
    if (get("sharing").hidden || !get("consent").checkVisibility()) throw Error("Sharing setting not reachable");
    get("consent").click();
    if (get("prompt").value !== "draft" || get("send").disabled) throw Error("Draft not ready after enabling sharing");
  })()`);

  for (const stage of ["budget", "balance", "quota"]) {
    await page.evaluate(`document.getElementById("send").click()`);
    await checkNotice(page, locale, stage, labels[stage]);
  }
  await page.evaluate(`window.fixtureEvent("expired")`);
  await checkNotice(page, locale, "expired", labels.expired);
}

let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;
const fixture = mkdtempSync(join(tmpdir(), "account-window-"));
try {
  chrome = await launchChrome(executable);
  writeFileSync(join(fixture, "index.html"), read("electron/mobile-chat/index.html")
    .replace('<script type="module" src="account.js">', '<script defer src="account.js">'));
  writeFileSync(join(fixture, "account.css"), read("electron/mobile-chat/account.css"));
  writeFileSync(join(fixture, "account.js"), script.outputFiles[0].text);
  for (const row of registry) {
    const staged = "localization/staging/" + row.id + ".json";
    if (!row.shipping && !existsSync(new URL(staged, root))) throw Error(row.id + " missing account fixture");
    const strings = row.shipping ? JSON.parse(read("src/locales/" + row.id + ".json")) : JSON.parse(read(staged)).desktop;
    const required = (key: string): string => {
      const value = strings[key];
      if (typeof value !== "string" || !value.trim()) throw Error(row.id + " missing " + key);
      return value;
    };
    const labels = Object.fromEntries(accountKeys.map(key => [key.slice("native.accountChat.".length), required(key)]));
    const toolLabels = { tools: required("sidebar.tools"), stop: required("kenGoal.stop") };
    const info = {
      language: row.tag, toolLabels, settingsLabel: required("native.menu.settings"),
      host: "mobile.example.invalid", labels, styles, maxMessageBytes: 1024, skin: "daylight",
    };
    const page = await chrome.newPage({ storage: {} });
    try {
      await page.send("Network.enable");
      await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          let attempts = 0;
          const failures = ["budget", "balance", "quota"];
          window.account = {listen(handler) { window.fixtureEvent = handler; }, async request(op, args) {
          if (op === "info") return ${JSON.stringify(info)};
          if (op === "device") return {code:"1234-5678"};
          if (op === "login" && args.save === true) return attempts++ === 0 ? {error: "devicePending"} : {};
          if (op === "send" && args.consent && args.text === "draft") return {error: failures.shift()};
          if (op === "code") return {};
          if (op === "task" && args.action === "select" && args.target === "first") return {};
          if (op === "create") return {id:"second"};
          if (op === "read") {
            const id = args.threadId || "first";
            return {id, viewId:id, validViews:["first","second"], before:true,
              threads:[{id:"first",title:"Test 42"},{id:"second",title:"Test 43",busy:true,turnId:"turn-2"}],
              messages:[{role:"user",text:"StartupBot 42"},{role:"bot",text:"ABC".repeat(40)},{role:"user",text:"سلام ۱۲۳"}]};
          }
          throw Error("unexpected operation");
        }}; })();`,
      });
      await page.send("Page.navigate", { url: pathToFileURL(join(fixture, "index.html")).href });
      if (!await page.waitFor("document.querySelector('#login')?.hidden === false", 8000)) throw Error(row.id + " not ready");
      for (const [width, height] of viewports) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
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
      await chat(page, row.id, row.dir, labels as Record<string, string>);
    } finally { await page.close(); }
  }
} finally {
  try { await chrome?.close(); } finally { await removeTempDir(fixture); }
}

const failures = checks.filter(check => check.defects.length);
console.log(JSON.stringify({ checks: checks.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
