import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchChrome } from "../testing/bench-desktop-page.ts";
import { mobileCatalog, renderMobilePage } from "../../apps/ai-pilot/mobile-catalog.mjs";
import { inboxSkinCSS } from "../../cloudflare/control-plane/inbox/skin-css.mjs";
import registry from "../../shared/localization/registry.json" with { type: "json" };

const [executable, output] = process.argv.slice(2);
if (!executable) throw Error("Pass Chrome and an optional screenshot directory");
if (output) mkdirSync(output, { recursive: true });
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const inbox = file => read("cloudflare/control-plane/inbox/public/" + file);
const icons = existsSync(new URL("../../cloudflare/control-plane/inbox/public/inbox-icons.svg", import.meta.url))
  ? inbox("inbox-icons.svg").replace("<svg ", '<svg style="display:none" ') : "";
const moduleURL = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const select = moduleURL(inbox("inbox-select.js").replace("./inbox-select-template.js", moduleURL(inbox("inbox-select-template.js"))));
const css = inboxSkinCSS(read("src/styles.css")) + inbox("inbox-select.css") + inbox("inbox.css").replace(/^@import .+;/, "");
const rows = registry.filter(row => row.shipping);
const labels = Object.fromEntries(rows.map(({ id }) => [id, Object.fromEntries(
  Object.entries(JSON.parse(read("src/locales/" + id + ".json"))).filter(([key]) => key.startsWith("personalInbox.")),
)]));
const translations = moduleURL("export const languageNames = {}, messages = " + JSON.stringify(labels));
const translate = moduleURL(inbox("inbox-i18n.js").replace("./inbox-messages.js", translations)
  .replace("./catalog-i18n.js", moduleURL(inbox("catalog-i18n.js"))));
const chrome = await launchChrome(executable);
const failures = [];
let checks = 0;

function measure(section, direction) {
  const panel = section === "rooms" ? document.querySelector("#inbox > aside") : document.getElementById(section);
  const defects = [];
  const rect = panel.getBoundingClientRect();
  if (document.documentElement.dir !== direction && !(direction === "ltr" && !document.documentElement.dir)) defects.push("direction");
  const language = document.getElementById("mail-lang");
  if (language?.offsetWidth) {
    const style = getComputedStyle(language);
    const canvas = document.createElement("canvas").getContext("2d");
    canvas.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const available = language.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (canvas.measureText(language.selectedOptions[0].textContent).width > available + 1) defects.push("clipped language");
    const logout = document.getElementById("logout");
    if (!logout.hidden && (logout.scrollWidth > logout.clientWidth || logout.scrollHeight > logout.clientHeight))
      defects.push("clipped logout");
    const account = document.getElementById("account");
    if (account.textContent && account.clientWidth < 80) defects.push("unreadable account");
  }
  if (Math.abs(rect.left + rect.right - innerWidth) > 2) defects.push("unequal margins");
  if (panel.scrollWidth > panel.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1) defects.push("horizontal scroll");
  for (const item of panel.querySelectorAll("button, input, a, p, h2, label, summary, textarea, select")) {
    if (!item.checkVisibility() || !item.offsetWidth || item.classList.contains("sr")) continue;
    const box = item.getBoundingClientRect();
    const name = item.id || item.name || item.tagName;
    if (box.left < 12 || box.right > innerWidth - 12) defects.push(name + " gutter");
    if (item.matches('input[dir="ltr"], input[type="email"], input[type="password"]') && getComputedStyle(item).direction !== "ltr") defects.push(name + " input direction");
    if (item.matches("input,button,a,summary,textarea,select") && (item.type === "checkbox" ? item.closest("label").getBoundingClientRect().height : box.height) < 44) defects.push(name + " touch");
    if (item.matches('#deviceApproval p:is(:lang(zh),:lang(ja),:lang(ko))')) {
      const range = document.createRange();
      range.selectNodeContents(item);
      const lines = Array.from(range.getClientRects());
      if (lines.length > 1 && lines.at(-1).width < lines[0].width / 3) defects.push("short final line");
      if (item.matches(":lang(ko)") && getComputedStyle(item).wordBreak !== "keep-all") defects.push("split words");
    }
    if (item.id === "loginButton") {
      const style = getComputedStyle(item);
      const root = getComputedStyle(document.documentElement);
      if (style.backgroundColor !== root.color || style.color !== root.backgroundColor) defects.push("primary colors");
    }
    if (!item.matches("input") && (item.scrollHeight > item.clientHeight + 1 || item.scrollWidth > item.clientWidth + 1))
      defects.push(name + " overflow");
    if (!item.matches("input,textarea,[role=status],[data-i18n-title][title]") && !item.textContent.trim()
        && !item.querySelector("input[placeholder]")) defects.push(name + " empty");
    if (item.matches("select") && !item.selectedOptions[0]?.textContent.trim()) defects.push(name + " option");
  }
  return defects;
}

try {
  const page = await chrome.newPage({ storage: {} });
  await page.send("Network.enable");
  await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const load = async (html, extraStyles = "") => {
    const safe = html.replace(/<link\b[^>]*>|<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace("<head>", "<head><style>" + css + extraStyles + "</style>");
    await page.evaluate(`document.open(); document.write(${JSON.stringify(safe)}); document.close();`);
  };
  for (const section of ["signin", "login"]) {
    if (section === "signin") {
      await load(inbox("index.html").replaceAll("/inbox-icons.svg#", "#").replace("<body>", "<body>" + icons),
        inbox("messages.css") + inbox("inbox-preferences.css"));
      await page.evaluate(`(async () => {
        const select = await import("${select}");
        select.installInboxSelects();
        window.setLanguage = (await import("${translate}")).setLanguage;
        for (const field of document.querySelectorAll('#mail-lang, select[name="locale"]')) {
          for (const row of ${JSON.stringify(rows)}) field.add(new Option(row.native, row.id));
        }
        document.getElementById("profile-email").textContent = "member@example.test";
        document.getElementById("signin").hidden = false;
      })()`);
    }
    for (const row of rows) {
      if (section === "signin") {
        await page.evaluate(`window.setLanguage("${row.id}"); document.querySelectorAll('#mail-lang, select[name="locale"]').forEach(item => { item.value = "${row.id}" })`);
      } else {
        const pack = mobileCatalog(row.tag);
        await load(renderMobilePage(read("apps/ai-pilot/mobile.html"), pack));
        await page.evaluate(`(() => {
          const messages = ${JSON.stringify(pack.messages)};
          for (const node of document.querySelectorAll("[data-t]")) node.textContent = messages[node.dataset.t];
          document.getElementById("login").hidden = false;
          document.getElementById("startupRetry").hidden = true;
          window.messages = messages;
          document.getElementById("deviceCode").textContent = "A012BC3456";
        })()`);
      }
      for (const { width, dark } of [{width: 320}, {width: 390}, {width: 320, dark: true}, {width: 390, dark: true}]) {
        await page.send("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
        });
        await page.evaluate(`document.documentElement.style.fontSize = "${dark ? "20px" : ""}"`);
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: width === 320 ? 568 : 844, deviceScaleFactor: 1, mobile: true });
        for (const stage of section === "signin" ? ["start", "code", "invite", "pair"] : ["start", "code", "browser", "deletion", "schedule"]) {
          await page.evaluate(`(async () => {
            const show = (id, visible) => { document.getElementById(id).hidden = !visible; };
            if ("${section}" === "signin") {
              const inboxStage = ["invite", "pair"].includes("${stage}");
              show("signin", !inboxStage);
              show("verify", "${stage}" === "code");
              show("inbox", inboxStage);
              show("logout", inboxStage);
              document.getElementById("account").textContent = inboxStage ? "reader@example.invalid" : "";
              document.getElementById("new-room").open = "${stage}" === "invite";
              const options = document.querySelector("#new-room .mail-options");
              options.hidden = false;
              options.open = true;
              document.querySelector(".contact-mail input").checked = true;
              document.getElementById("twin-pairing").open = "${stage}" === "pair";
              if (inboxStage) {
                const aside = document.querySelector("#inbox > aside");
                aside.scrollTop = 0;
                if ("${stage}" === "pair") document.getElementById("twin-pairing").scrollIntoView();
              }
            }
            else {
              document.getElementById("loginButton").textContent = window.messages["${stage}" === "start" ? "deviceLogin" : "login"];
              show("codeBox", "${stage}" === "code");
              show("deviceApproval", "${stage}" === "browser");
              show("changeEmail", "${stage}" !== "start");
              show("legacyCode", "${stage}" === "start");
            }
            await document.fonts.ready;
          })()`);
          const tools = ["deletion", "schedule"].includes(stage);
          if (section === "login") {
            await page.evaluate(`(() => {
              const get = id => document.getElementById(id);
              get("login").hidden = ${tools};
              get("chat").hidden = get("logout").hidden = !${tools};
              get("tools").open = ${tools};
              get("deletionPanel").open = "${stage}" === "deletion";
              get("deletionPanel").hidden = get("deletionForm").hidden = get("deletionVerify").hidden = false;
              get("aiRoutinePanel").open = "${stage}" === "schedule";
              if (${tools}) {
                const target = "${stage}" === "schedule" ? get("aiRoutineForm") : get("deletionVerify");
                target.scrollIntoView({ block: "end" });
              }
            })()`);
          }
          await page.evaluate(`(async () => {
            await new Promise(resolve => requestAnimationFrame(resolve));
            await Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition)
              .map(a => a.finished.catch(() => {})));
          })()`);
          const defects = await page.evaluate(`(${measure})("${tools ? "tools" : ["invite", "pair"].includes(stage) ? "rooms" : section}", "${row.dir}")`);
          checks++;
          if (defects.length) failures.push({ section, locale: row.id, width, stage, dark: !!dark, defects });
          const wrapSample = ["zh", "zh-tw", "ja", "ko"].includes(row.id) && stage === "browser";
          const capture = dark ? defects.length || (width === 320 && stage === "invite") :
            (width === 320 && (defects.length || stage !== "start")) || wrapSample;
          if (output && capture) {
            const { data } = await page.send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(output, [row.id, section, stage].join("-") + (width === 320 ? "" : "-" + width) + (dark ? "-large-dark" : "") + ".png"), Buffer.from(data, "base64"));
          }
        }
      }
    }
  }
  await page.close();
} finally {
  await chrome.close();
}
console.log(JSON.stringify({ checks, failures }, null, 2));
if (failures.length || checks !== rows.length * 36) process.exitCode = 1;
