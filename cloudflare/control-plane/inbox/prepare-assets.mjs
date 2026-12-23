import { inboxSkinCSS } from "./skin-css.mjs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LockKeyhole, BellOff, Bell, LogOut, Timer, Sparkles, Puzzle, Share, Pin, Forward, CircleCheck, Trash2, AudioLines, Mic, Paperclip, ArrowUp, ArrowDown, ArrowLeft, Smile, Image, Copy, Check, Reply, ChevronDown, ChevronUp,
  Settings, UserRound, RotateCcw, Bookmark, Plus, Clock, CircleAlert, LoaderCircle, FileText, Download, Users, Search, SquarePen, Ellipsis, X, MessageCircle, Info,
} from "lucide-react";
import { createServer } from "vite";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const workspace = createRequire(new URL("../../../package.json", import.meta.url));
const pkg = dirname(require.resolve("brotli-wasm"));
const out = fileURLToPath(new URL("./public/brotli-3.0.1/", import.meta.url));
await mkdir(out, { recursive: true });
for (const name of ["brotli_wasm.js", "brotli_wasm_bg.wasm"]) {
  await copyFile(join(pkg, "pkg.web", name), join(out, name));
}
await copyFile(join(pkg, "LICENSE"), join(out, "LICENSE"));

const sharedKeys = new Set([
  "composer.mention.people", "composer.mention.bots", "composer.mention.groups", "settings.vault.filter.all",
  "room.panel.members", "inbox.action.more", "notifications.title", "chat.newMessagesAria", "native.tray.open", "call.live.mute", "call.live.unmute", "connectedWorkspaces.create",
  "settings.section.skills", "publishedApps.card.preview", "skills.library.title", "apps.localPanels.invalid", "apps.localPanels.title", "browser.page.chooseFile",
  "activity.tool.team.askBot", "sidebar.search", "trace.action.back", "skills.library.noMatches",
  "model.effort.default", "engines.reset", "settings.profile.avatar.choose", "settings.profile.avatar.saveError",
  "settings.chatTextSize.title", "settings.chatTextSize.small", "settings.chatTextSize.medium", "settings.chatTextSize.large",
  "settings.chatWidth.title", "settings.chatWidth.standard", "settings.chatWidth.wide", "settings.chatWidth.full",
  "settings.customThemes.canvas", "settings.chatTextSize.line", "mascotColor.blue", "mascotColor.green", "mascotColor.purple", "mascotColor.pink",
  "settings.profile.name", "browser.panel.reconnecting", "chat.preview.share", "native.context.saveImageAs", "code.saveAsFile", "attach.showInFolder", "attach.showInFinder", "attach.previewAria",
  "pdf.zoomIn", "pdf.fitWidth", "inbox.action.previous", "inbox.action.next", "settings.customThemes.loading", "remoteDesktop.previewUnavailable",
  "sidebar.section.expand", "sidebar.section.collapse", "common.copy", "attach.copyImage", "attach.download", "chat.reply", "sidebar.bot.pin", "sidebar.section.pinned", "chat.unpin", "trace.action.select", "trace.action.forward", "common.delete",
  "common.saved", "rail.localPersonal", "common.save", "common.cancel", "common.close", "attach.image", "chat.retry", "chat.copyMessage", "chat.copyMessageDone", "chat.copyMessageFailed",
  "chat.jumpToLatestAria", "chat.day.today", "chat.day.yesterday", "chat.draftBlock.title", "chat.find",
  "chat.find.failed", "chat.find.unavailable", "chat.find.searching", "chat.find.placeholder", "chat.find.position", "chat.find.noResults", "chat.find.previous", "chat.find.next", "chat.find.close",
  "fileComments.sent", "people.remove", "composer.failed.dismissAria",
]);
const messages = {};
const mail = {};
const invitationLanguages = Object.fromEntries(JSON.parse(await readFile(new URL("../../../shared/localization/registry.json", import.meta.url), "utf8"))
  .map(({ id, native }) => [id, native]));
const mailKeys = ["emailSubject", "emailIntro", "emailOpen", "emailStop", "otpSubject", "otpBody"];
const privacy=JSON.parse(await readFile(new URL("./privacy.json",import.meta.url),"utf8"));
const languageNames = JSON.parse(await readFile(new URL("../../../shared/app-language-names.json", import.meta.url), "utf8"));
for (const locale of Object.keys(languageNames)) {
  const path = new URL("../../../src/locales/" + locale + ".json", import.meta.url);
  const catalog = JSON.parse(await readFile(path, "utf8"));
  catalog["settings.vault.filter.all"] ??= ({
    de: "Alle", es: "Todo", fr: "Tout", hi: "सभी", uk: "Усі", tr: "Tümü", pl: "Wszystko",
    ru: "Все", ko: "전체", fa: "همه",
  })[locale];
  const alerts = { de: "Neue Nachrichten", fr: "Nouveaux messages", hi: "नए संदेश", uk: "Нові повідомлення", fa: "پیام‌های جدید" };
  catalog["chat.newMessagesAria"] ??= alerts[locale] ?? catalog["personalInbox.messages"];
  const reconnect = { de:"Verbindung wird wiederhergestellt…", es:"Reconectando…", fr:"Reconnexion…",
    hi:"फिर से कनेक्ट हो रहा है…", uk:"Відновлення з’єднання…", tr:"Yeniden bağlanıyor…", fa:"در حال اتصال مجدد…" };
  catalog["browser.panel.reconnecting"] ??= reconnect[locale];
  const saveAs = {
    de: "Als Datei speichern", es: "Guardar como archivo", fr: "Enregistrer comme fichier",
    hi: "फ़ाइल के रूप में सहेजें", uk: "Зберегти як файл", tr: "Dosya olarak kaydet",
    pl: "Zapisz jako plik", ru: "Сохранить как файл",
  };
  catalog["code.saveAsFile"] ??= saveAs[locale];
  if (locale === "fa") {
    catalog["chat.preview.share"] ??= "اشتراک‌گذاری";
    catalog["settings.profile.name"] ??= "نام شما";
  }
  catalog["native.tray.open"] ??= "StartupBot";
  mail[locale] = Object.fromEntries(mailKeys.map(key => {
    const value = catalog["personalInbox." + key];
    if (!value?.trim()) throw new Error("Missing inbox email text for " + locale + ": " + key);
    return [key, value];
  }));
  messages[locale] = Object.fromEntries(Object.entries(catalog).filter(([key]) =>
    (key.startsWith("personalInbox.") && !mailKeys.includes(key.slice("personalInbox.".length))) || key.startsWith("composer.dictation.") || sharedKeys.has(key)));
  for (const key of Object.keys(privacy.en)) {
    if (!privacy[locale]?.[key]?.trim()) throw new Error("Missing privacy label "+locale+" "+key);
    messages[locale][key]=privacy[locale][key];
  }
}

const placeholders = text => (text.match(/\{\w+\}/g) ?? []).sort().join(",");
for (const [key, original] of Object.entries(messages.en)) {
  for (const [locale, catalog] of Object.entries(messages)) {
    const translated = catalog[key];
    if (!translated?.trim() || placeholders(translated) !== placeholders(original)) {
      throw new Error("Missing or incompatible Messages label for " + locale + ": " + key);
    }
  }
}
const logo = await readFile(new URL("../../../public/startupbot-icon-180.png", import.meta.url));
const logoPath = new URL("../src/inbox-logo.json", import.meta.url);
const logoContents = JSON.stringify({png: logo.toString("base64")}) + "\n";
if (await readFile(logoPath, "utf8").catch(() => "") !== logoContents) await writeFile(logoPath, logoContents);
const pushLabels = Object.fromEntries(Object.entries(messages).map(([locale, catalog]) => [locale, {
  invite: catalog["personalInbox.invitation"], newMessages: catalog["chat.newMessagesAria"],
}]));
const labelPath = new URL("../src/inbox-push-labels.json", import.meta.url);
const labelContents = JSON.stringify(pushLabels, null, 2) + "\n";
if (await readFile(labelPath, "utf8").catch(() => "") !== labelContents) await writeFile(labelPath, labelContents);
const mailPath = new URL("../src/inbox-mail-text.json", import.meta.url);
const mailContents = JSON.stringify(mail, null, 2) + "\n";
if (await readFile(mailPath, "utf8").catch(() => "") !== mailContents) await writeFile(mailPath, mailContents);

const root = fileURLToPath(new URL("../../../", import.meta.url));
const pdf = dirname(require.resolve("pdfjs-dist/package.json"));
const renderer = join(root, "cloudflare/control-plane/inbox/public/pdfjs");
await mkdir(renderer, { recursive: true });
await copyFile(join(pdf, "LICENSE"), join(renderer, "LICENSE"));
for (const name of ["pdf", "pdf.worker"]) {
  await copyFile(join(pdf, "legacy/build", name + ".min.mjs"), join(renderer, name + ".js"));
}
await build({
  entryPoints: [join(root, "src/lib/clipboard-write.ts")],
  outfile: fileURLToPath(new URL("./public/inbox-copy-text.js", import.meta.url)),
  format: "esm", platform: "browser", bundle: true,
});
await build({
  entryPoints: [join(root, "shared/inbox-share.ts")],
  outfile: fileURLToPath(new URL("./public/inbox-share-content.js", import.meta.url)),
  format: "esm", platform: "browser", bundle: true, minify: true,
});
const vite = await createServer({
  root, configFile: false, appType: "custom", logLevel: "error",
  resolve: { alias: { "@": join(root,"src") } },
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
let selectMarkup;
try {
  const { Select } = await vite.ssrLoadModule("/src/components/Select.tsx");
  selectMarkup = renderToStaticMarkup(createElement(Select, { size:"sm", native:true }));
} finally {
  await vite.close();
}
await writeFile(new URL("./public/inbox-select-template.js", import.meta.url),
  "export const selectMarkup = " + JSON.stringify(selectMarkup) + ";\n");
await writeFile(new URL("./public/inbox-messages.js", import.meta.url), [
  ["messages", messages], ["languageNames", languageNames], ["invitationLanguages", invitationLanguages],
].map(([name, value]) => "export const " + name + " = " + JSON.stringify(value) + ";").join("\n") + "\n");


const icons = { lock: LockKeyhole, mute: BellOff, unmute: Bell, leave: LogOut, timer: Timer, skill: Sparkles, plugin: Puzzle, share: Share, pin: Pin, forward: Forward, select: CircleCheck, trash: Trash2, clip: Paperclip, send: ArrowUp, latest: ArrowDown, back: ArrowLeft, smile: Smile, image: Image, copy: Copy, sent: Check,
  quote: Reply, previous: ChevronUp, next: ChevronDown, settings: Settings, account: UserRound, reset: RotateCcw, bookmark: Bookmark,
  add: Plus, wait: Clock, error: CircleAlert, sending: LoaderCircle, file: FileText, down: Download, group: Users, search: Search, new: SquarePen, more: Ellipsis, close: X, chat: MessageCircle, info: Info, mic: Mic, "audio-lines": AudioLines };
const symbols = Object.entries(icons).map(([name, Icon]) => {
  const svg = renderToStaticMarkup(createElement(Icon));
  return svg.replace(/^<svg[^>]*>/, '<symbol id="i-' + name + '" viewBox="0 0 24 24">').replace(/<\/svg>$/, "</symbol>");
});
await writeFile(new URL("./public/inbox-icons.svg", import.meta.url), '<svg xmlns="http://www.w3.org/2000/svg">' + symbols.join("") + "</svg>\n");

const styles = await readFile(new URL("../../../src/styles.css", import.meta.url), "utf8");
await writeFile(new URL("./public/inbox-skins.css", import.meta.url), inboxSkinCSS(styles));

await build({
  entryPoints:[fileURLToPath(new URL("./private.ts",import.meta.url))],
  outfile:fileURLToPath(new URL("./public/inbox-private-crypto.js",import.meta.url)),
  banner: { js: "/*! jose\n" + await readFile(join(dirname(workspace.resolve("jose/package.json")), "LICENSE.md"), "utf8") + "*/" },
  platform:"browser", target:"es2022", format:"esm", bundle:true, minify:true,
});
