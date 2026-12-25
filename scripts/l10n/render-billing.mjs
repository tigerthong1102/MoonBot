import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchChrome } from "../testing/bench-desktop-page.ts";
import registry from "../../shared/localization/registry.json" with { type: "json" };

const [executable, dist, output] = process.argv.slice(2);
if (!executable || !dist) throw Error("Pass Chrome, the Vite output directory and an optional screenshot directory");
if (output) mkdirSync(output, { recursive: true });
const moves = process.env.MOVE_SCENES === "1";
const rows = registry.filter(row => row.shipping || moves);
const drafts = new Map(rows.filter(row => !row.shipping).map(({ id }) => {
  const data = JSON.parse(readFileSync(join("localization/staging", id + ".json"), "utf8"));
  return [id, data.desktop];
}));
const entry = readFileSync(join(dist, "index.html"), "utf8");
const cssPath = entry.match(/<link rel="stylesheet"[^>]*href="\/([^"]+)"/)[1];
const css = readFileSync(join(dist, cssPath), "utf8").replace(/url\(\/?assets\/([\w.-]+\.woff2)\)/g,
  (_, font) => "url(data:font/woff2;base64," + readFileSync(join(dist, "assets", font)).toString("base64") + ")");
const mode = process.env.COMPANY_SCENES || process.env.BACKUP_SCENES ? "backup" : moves || process.env.SERVER_SCENES ? "server" : process.env.CONNECTION_SCENES ? "connection" : process.env.LANGUAGE_SCENES ? "language" : process.env.DEVICE_SCENES ? "device" : process.env.CALL_SCENES ? "call" : process.env.COMPOSER_SCENES ? "composer" : process.env.APPROVAL_SCENES ? "approval" :
  process.env.ACCESS_SCENES ? "access" : process.env.SETUP_SCENES ? "setup" : "billing";
const bundle = await build({
  entryPoints: [`scripts/l10n/${mode === "setup" ? "billing" : mode}-scenes.jsx`], bundle: true, platform: "browser", format: "iife", loader: { ".css": "empty", ".png": "dataurl" },
  plugins: [{ name: "offline-scenes", setup(build) {
    build.onResolve({ filter: /.*/ }, args => args.kind === "dynamic-import" && !args.path.endsWith(".json")
      ? { path: args.path, external: true } : undefined);
  } }],
  alias: { "@": join(process.cwd(), "src") }, jsx: "automatic", write: false,
  banner: { js: "var fixtureImages = () => ({});" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}", "import.meta.glob": "fixtureImages" },
});
const views = {
  backup: process.env.COMPANY_SCENES
    ? ["company", "companyCreate", "daily", "legacy", "restore", "delete", "uploading", "failure", "saved"].map(view => "company:" + view)
    : ["scope", "export", "import", "rejected", "preview", "blocked", "restart"],
  server: moves ? ["move", "moveFailed"] : ["lendOff", "lendOn", "update", "cantReach", "signedOut", "insecure", "permissions", "paused", "move"],
  connection: ["connectionEmpty", "connectionForm", "connectionInline", "connectionCode", "addressHidden", "addressVisible"],
  language: ["languageSystem", "languageChoice", "languageMenu"],
  device: ["typed", "linked", "details", "guestShare", "ownerShare", "emptyShare", "phones", "shared", "removed", "serverCommands"],
  call: ["openai", "azure", "custom", "gemini", "elevenlabs", "fish", "codex", "overrideFish", "overrideOpen"],
  composer: ["commands", "mention", "unmatched", "retry", "excerpt", "stop", "stopping", "next", "capacity", "context", "roomContext"],
  approval: ["menuWide", "menuCompact", "session", "key", "command", "computer", "longSite", "outbound"],
  access: ["none", "view", "chat", "edit", "phone", "suggest", "department"],
  setup: ["accountEntry", "pending", "limits", "devices", "addCloud", "checklist", "intent", "signin", "files", "lent", "welcome", "usage", "usageCard", "paidUpgrade", "trialUpgrade"],
  billing: ["choose", "pay", "late", "cancel", "done", "resume", "reset", "code", "replace"],
}[mode];
const screens = [[320, 568, 16], [390, 780, 16], [568, 320, 16], [640, 780, 16], [1024, 800, 16], [320, 568, 20], [568, 320, 20]];
if (mode === "composer") screens.push([667, 375, 20], [844, 390, 20]);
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
  let script = bundle.outputFiles[0].text;
  for (const path of ["/startupbot-icon-192.png", "/startupbot-mascot-192.png"]) {
    const image = readFileSync("public" + path).toString("base64");
    script = script.replaceAll(path, "data:image/png;base64," + image);
  }
  await page.evaluate(script);
  for (const [width, height, font] of screens) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    for (const row of rows) for (const view of views) {
      const defects = await page.evaluate(`(async () => {
        document.documentElement.style.fontSize = "${font}px";
        document.documentElement.lang = "${row.tag}";
        document.documentElement.dir = "${row.dir}";
        await window.renderScene("${row.id}", "${view}", ${JSON.stringify(drafts.get(row.id) ?? null)});
        const root = document.querySelector("dialog[open],[role=dialog],[role=alertdialog]") ?? document.getElementById("root");
        const failures = [];
        if ("${view}" === "accountEntry") {
          const email = root.querySelector('input[type="email"]');
          const tiles = [...root.querySelectorAll("[data-provider-grid] button")];
          const rows = new Map();
          for (const tile of tiles) {
            const y = Math.round(tile.getBoundingClientRect().top);
            rows.set(y, (rows.get(y) ?? 0) + 1);
          }
          if (!email || email.clientWidth < 140 || email.scrollWidth > email.clientWidth + 1) failures.push("email width");
          if (tiles.length !== 6 || new Set(rows.values()).size !== 1) failures.push("uneven provider grid");
        }
        if (root.matches("[data-share-bot]") && /(botAccess|lookedAfter)[.][a-zA-Z]/.test(root.textContent)) failures.push("untranslated key");
        if (root.scrollWidth > innerWidth + 1) failures.push("page overflow");
        if (root.closest(".ui-scrim") && Number(getComputedStyle(root.closest(".ui-scrim")).opacity) < 1) failures.push("opening transition");
        if ("${view}" === "computer") {
          const site = root.querySelector("[data-ask-card=approval] bdi");
          if (!site || site.dir !== "ltr" || site.querySelector("[data-approval-site]")?.textContent !== "calendar.example.invalid" ||
              site.getBoundingClientRect().height > parseFloat(getComputedStyle(site).lineHeight) + 1) failures.push("split permission site");
        }
        const menu = root.matches("[data-context-panel]") ? root : root.querySelector("[data-approval-mode] [role=menu],[data-call-menu]");
        if (menu) {
          const box = menu.getBoundingClientRect();
          if (box.top < 10 || box.bottom > innerHeight - 10 || box.left < 10 || box.right > innerWidth - 10 ||
            menu.clientHeight < 44 || menu.scrollWidth > menu.clientWidth + 1) failures.push("menu outside viewport");
        }
        const night = root.querySelector("[data-night-card]");
        if (night) {
          const art = night.querySelector(":scope > svg");
          const text = night.querySelector(":scope > div");
          if (night.scrollHeight > night.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1) failures.push("hero overflow");
          if (art.getClientRects().length && (night.clientWidth < 760 || text.clientWidth > night.clientWidth * .6 + 1)) failures.push("art behind text");
        }
        const close = root.querySelector(":scope > button[aria-label], [data-dialog-title] button");
        if (close && close.getBoundingClientRect().top < root.getBoundingClientRect().top - 1) failures.push("hidden close button");
        const pairingDetails = root.querySelector("[data-pairing-details][open]");
        if (pairingDetails) {
          const address = pairingDetails.querySelector("[data-pairing-address]");
          const cancel = pairingDetails.nextElementSibling;
          if (innerHeight >= 568 && "${font}" === "16" && cancel.getBoundingClientRect().bottom > innerHeight + 1) failures.push("cancel below fold");
          if (getComputedStyle(address).direction !== "ltr") failures.push("address direction");
          if (address.scrollWidth > address.clientWidth + 1) failures.push("address clipped");
        }
        const koreanForm = root.querySelector('form:is([data-place-add="connect-server"], [data-place-add="own-server"]):lang(ko)');
        if (koreanForm && getComputedStyle(koreanForm).wordBreak !== "keep-all") failures.push("Korean word wrapping");
        const heading = root.querySelector("#cloud-add-title");
        if (heading && heading.getBoundingClientRect().top < root.getBoundingClientRect().top) failures.push("hidden title");
        const warning = root.querySelector("#cloud-cancel-warning, p[data-autofocus]");
        if (warning && (warning.getBoundingClientRect().top < root.getBoundingClientRect().top || warning.getBoundingClientRect().top > innerHeight - 20)) failures.push("warning above viewport");
        const byteCount = root.querySelector("[data-backup-summary] dd:last-of-type");
        if (byteCount) {
          const range = document.createRange();
          range.selectNodeContents(byteCount);
          if (range.getBoundingClientRect().height > parseFloat(getComputedStyle(byteCount).lineHeight) + 1) failures.push("split byte count");
        }
        const nodes = root.querySelectorAll("[data-company-backup] input:not([type=checkbox]),[data-company-backup] label,[data-company-backup] summary,[data-backup-summary] dt,[data-backup-summary] dd,#backup-import bdi,#backup-import input,#backup-export input,[data-settings-dialog]:has(#backup-import) input,[data-server-row],[data-server-where],[data-server-state],[data-lend-line],[data-server-behind],button,[data-pairing-details] summary,textarea,[data-own-server-link],[data-own-server-code],p,h1,h2,h3,li,[data-composer-sources] input,[data-composer-sources] summary,[data-composer-sources] select:not([aria-hidden=true]),[data-ask-card=approval] bdi,[data-approval-scope],[data-share-bot] label,[data-share-bot] bdi,[data-share-bot] input,#confirm-dialog-body,legend,code,[role=status],[data-dialog-title],[data-setting-row]");
        for (const node of nodes) {
          if (!node.getClientRects().length || node.closest(".sr-only")) continue;
          const name = node.id || node.tagName;
          const box = node.getBoundingClientRect();
          if (box.left < 10 || box.right > innerWidth - 10) failures.push(name + " outside gutter");
          if (node.scrollWidth > node.clientWidth + 1 || (node.scrollHeight > node.clientHeight + 1 && !(node.matches("textarea") && node.value && getComputedStyle(node).overflowY === "auto"))) failures.push(name + " clipped " + node.className + " " + [node.clientWidth,node.scrollWidth,node.clientHeight,node.scrollHeight].join(","));
          if (innerWidth < 640 && node.matches("button,[data-company-backup] summary,[data-pairing-details] summary,textarea,input,[data-composer-sources] summary,[data-composer-sources] select:not([aria-hidden=true]),[data-share-suggestion]") && box.height < 44) failures.push(name + " touch height");
          if (innerWidth < 640 && node.matches("button") && box.width < 44) failures.push(name + " touch width " + node.className);
          if (node.matches("code") && getComputedStyle(node).direction !== "ltr") failures.push("code direction");
          if (node.matches("[role=status]") && (box.width < 5 || box.height < 5)) failures.push("hidden status");
        }
        if (document.documentElement.dir !== "${row.dir}") failures.push("direction");
        const token = root.querySelector("[data-cloud-intent] bdi");
        if (token) {
          const field = root.querySelector("textarea");
          if ("${view}" === "pending" && (!field.value || root.querySelector("kbd"))) failures.push("wrong pending state");
          const x = token.getBoundingClientRect();
          const area = field.getBoundingClientRect();
          const rtl = document.documentElement.dir === "rtl";
          const pad = parseFloat(getComputedStyle(field).textIndent);
          const send = field.nextElementSibling.getBoundingClientRect();
          if (rtl ? x.left < area.right - pad || send.right > area.left : x.right > area.left + pad || send.left < area.right) failures.push("composer overlap");
        }
        if (root.matches("[role=alertdialog]") && root.scrollTop > 0) failures.push("confirmation text above viewport");
        if (!nodes.length) failures.push("empty");
        const panel = root.matches("[data-settings-dialog]") ? root.firstElementChild : root;
        const rect = panel.getBoundingClientRect();
        if (rect.top < -1 || rect.bottom > innerHeight + 1) failures.push("unreachable dialog");
        const options = root.querySelector("[data-share-suggestion]");
        for (const action of root.querySelectorAll(options ? "[data-share-suggestion],input" : "button,[data-company-backup] summary,[data-company-backup] input,[data-pairing-details] summary,textarea,[data-own-server-link],[data-own-server-code],[data-composer-sources] summary,[data-composer-sources] input,[data-composer-sources] select:not([aria-hidden=true]),[role=switch],[data-share-bot] input")) {
          if (!action.getClientRects().length || action.closest(".sr-only")) continue;
          const offsets = [];
          for (let p = action.parentElement; p; p = p.parentElement) offsets.push([p,p.scrollTop,p.scrollLeft]);
          action.scrollIntoView({block:"center", behavior:"instant"});
          const box = action.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const enabled = !action.matches(":disabled,[aria-disabled=true]");
          if (box.top < -1 || box.bottom > innerHeight + 1 || (enabled && !action.contains(hit))) {
            failures.push("unreachable control " + action.outerHTML.slice(0, 110));
          }
          for (const [p,top,left] of offsets) p.scrollTo({top,left,behavior:"instant"});
        }
        return failures;
      })()`);
      if (defects.length) failures.push({ width, height, font, locale: row.id, view, defects });
      checks++;
      if (output && width === 320 && font === 16) {
        const { data } = await page.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(output, row.id + "-" + view.replace(":", "-") + ".png"), Buffer.from(data, "base64"));
        if (mode === "backup" || mode === "server" || mode === "device" || mode === "call" || ["commands", "stop", "mention", "command", "menuWide", "menuCompact", "phone", "edit", "cancel", "replace", "late", "pending", "devices", "intent", "signin", "files", "lent", "welcome", "usage"].includes(view)) {
          if (mode === "backup" && view === "preview") {
            for (const [part, selector] of [["notice", "[data-backup-summary] li:nth-child(3)"], ["warning", "[data-backup-summary] + div"]]) {
              await page.evaluate(`document.querySelector("${selector}").scrollIntoView({block:"start",behavior:"instant"})`);
              const shot = await page.send("Page.captureScreenshot", { format: "png" });
              writeFileSync(join(output, row.id + "-" + view + "-" + part + ".png"), Buffer.from(shot.data, "base64"));
            }
          }
          if (moves && await page.evaluate(`(() => {
            const dialog = document.querySelector("[role=alertdialog]");
            if (dialog.scrollHeight < dialog.clientHeight * 1.75) return false;
            dialog.scrollTop = (dialog.scrollHeight - dialog.clientHeight) / 2;
            return true;
          })()`)) {
            const middle = await page.send("Page.captureScreenshot", { format: "png" });
            writeFileSync(join(output, row.id + "-" + view + "-middle.png"), Buffer.from(middle.data, "base64"));
          }
          const bottom = await page.evaluate(`(() => {
            const root = document.querySelector("dialog[open],[role=dialog],[role=alertdialog]") ?? document.getElementById("root");
            const target = root.querySelector("[data-welcome-files=folders]") ?? root.querySelector("[role=alert]") ?? Array.from(root.querySelectorAll("button")).at(-1);
            target.scrollIntoView({block:"center",behavior:"instant"});
            const {top,bottom} = target.getBoundingClientRect();
            return top >= 0 && bottom <= innerHeight + 1;
          })()`);
          if (!bottom) failures.push({ width, height, font, locale: row.id, view, defects: ["unreachable warning or confirmation"] });
          const end = await page.send("Page.captureScreenshot", { format: "png" });
          writeFileSync(join(output, row.id + "-" + view.replace(":", "-") + "-end.png"), Buffer.from(end.data, "base64"));
        }
      }
    }
  }
  await page.close();
} finally { await chrome.close(); }
console.log(JSON.stringify({ checks, failures }, null, 2));
if (failures.length || checks !== rows.length * views.length * screens.length) process.exitCode = 1;
