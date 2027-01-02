import { readFileSync } from "node:fs";
import { catalogDirection, catalogLanguage, catalogTranslator } from "../../cloudflare/control-plane/inbox/public/catalog-i18n.js";
import languageNames from "../../shared/app-language-names.json" with { type: "json" };
import animals from "../../shared/animal-library/words.json" with { type: "json" };

export const sharedKeys = {
  "company.opc_disabled": "browserCompany.unavailable",
  "company.registrationSaved": "common.saved",
  "company.registrationDraft": "kenGoal.draft",
  "company.chooseFile": "browser.page.chooseFile",
  "company.export": "browserCompany.export",
  "company.search": "settings.search",
  "company.paused": "settings.aiTwin.paused",
  "company.title": "kenGoal.company.title",
  "company.edit": "kenGoal.company.edit",
  "company.goalField": "kenGoal.company.goalField",
  "company.cancel": "common.cancel",
  "company.discard": "memory.discard",
  "company.loading": "history.loading",
  "company.error": "browserCompany.error",
  "company.opc_invalid": "browserCompany.opc_invalid",
  "company.opc_changed": "browserCompany.opc_changed",
  "company.opc_stale": "browserCompany.opc_stale",
  agentCreate: "rail.localCreate",
  agentCount: "native.lendTray.bots",
  agentDone: "common.done",
  agentAskKen: "kenGoal.direct",
  zaloTrial: "zaloDemo.bot",
  personal_credit_exhausted: "native.accountChat.balance",
  reportTokens: "native.accountChat.reportTokens",
  reportInput: "native.accountChat.reportInput",
  reportOutput: "native.accountChat.reportOutput",
  reportModels: "native.accountChat.reportModels",
  reportPeriod: "native.accountChat.reportPeriod",
  reportLifetime: "native.accountChat.reportLifetime",
  reportToday: "native.accountChat.reportToday",
  reportTitle: "native.accountChat.reportTitle",
  usageTitle: "settings.page.spending",
  reportApi: "usage.web.apiUsage",
  reportCaps: "usage.caps.title",
  reportDaily: "usage.caps.dailyUsd",
  reportReset: "paidChat.resets",
  reportChecked: "limits.checked",
  reportNoQuota: "limits.unavailable",
  reportAvailable: "native.accountChat.reportAvailable",
  reportExpires: "native.accountChat.reportExpires",
  reportSettled: "native.accountChat.reportSettled",
  reportPending: "native.accountChat.reportPending",
  reportOwn: "native.accountChat.reportOwn",
  reportPrior: "native.accountChat.reportPrior",
  reportMissing: "native.accountChat.reportMissing",
  accountSecurity: "native.accountChat.accountSecurity",
  deviceLogin: "native.accountChat.deviceLogin",
  deviceMatch: "native.accountChat.deviceMatch",
  devicePending: "native.accountChat.devicePending",
  deviceExpired: "native.accountChat.deviceExpired",
  browserOpen: "native.accountChat.browserOpen",
  legacyCode: "native.accountChat.legacyCode",
  sendingCode: "personalInbox.sending",
  invalidLoginCode: "personalInbox.invalidCode",
  chooseModel: "model.choose",
  findModel: "model.search",
  refreshModels: "model.refreshTitle",
  model_unavailable: "knowledge.answerProviderUnavailable",
  invalid_model: "knowledge.answerProviderUnavailable",
  transcript: "settings.appearance.chat",
  copy: "connect.copy",
  copyLink: "task.copyLink",
  cancel: "common.cancel",
  retry: "connectors.action.reconnect",
  email: "email.address",
  login: "personalInbox.signIn",
  logout: "accounts.signOut",
  settings: "settings.title",
  history: "personalInbox.conversations",
  new: "personalInbox.newConversation",
  empty: "personalInbox.newConversation",
  rename: "rail.rename",
  edit: "native.role.edit",
  save: "common.save",
  remove: "common.delete",
  send: "chat.send",
  stop: "chat.stop",
  you: "personalInbox.you",
};
const cached = new Map();
const batchWords = new Map();

function loadPack(language) {
  if (!cached.has(language)) {
    const catalog = JSON.parse(readFileSync(new URL("../../src/locales/" + language + ".json", import.meta.url), "utf8"));
    const messages = Object.fromEntries(Object.entries(catalog)
      .filter(([key]) => key.startsWith("mobileChat."))
      .map(([key, value]) => [key.slice("mobileChat.".length), value]));
    for (const [key, source] of Object.entries(sharedKeys)) {
      if (Object.hasOwn(catalog, source)) messages[key] = catalog[source];
    }
    cached.set(language, messages);
  }
  return cached.get(language);
}

export function mobileCatalog(tag) {
  const locale = catalogLanguage(tag, languageNames);
  const english = loadPack("en");
  const t = catalogTranslator(loadPack(locale), english);
  const messages = Object.fromEntries(Object.keys(english).map(key => [key, t(key)]));
  if (!batchWords.has(locale)) {
    const names = animals.names[locale] ?? animals.names.en;
    batchWords.set(locale,Object.entries(animals.names.en).map(([key,name]) => [
      key, names[key] ?? name, name, animals.names.vi[key], ...(animals.aliases.en[key] ?? []), ...(animals.aliases.vi[key] ?? []),
    ]));
  }
  return { locale, messages, languageNames, agentAnimals:batchWords.get(locale) };
}

export function preferredMobileLanguage(header = "") {
  const preferences = header.split(",").map(part => {
    const [tag, weight] = part.trim().split(/\s*;\s*/);
    const match = weight?.match(/^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i);
    return { tag, quality:weight === undefined ? 1 : match ? Number(match[1]) : 0 };
  }).filter(({ tag, quality }) => quality > 0 &&
    (catalogLanguage(tag, languageNames) !== "en" || /^en(?:[-_]|$)/i.test(tag)));
  return preferences.sort((left, right) => right.quality - left.quality)[0]?.tag || "en";
}

export function renderMobilePage(template, catalog) {
  // Even inert script data ends at an HTML closing script tag. Escape '<' before inserting JSON.
  const data = JSON.stringify(catalog).replaceAll("<", "\\u003c");
  const retry = catalog.messages.retry.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const direction = catalogDirection(catalog.locale) === "rtl" ? ' dir="rtl"' : "";
  return template.replace('<html lang="en">', () => '<html lang="' + catalog.locale + '"' + direction + '>')
    .replace('id="startupRetry" href="/mobile"', () => 'id="startupRetry" href="/mobile?lang=' + encodeURIComponent(catalog.locale) + '"')
    .replace("<!--mobile-retry-label-->", () => retry)
    .replace("<!--mobile-catalog-->", () => data);
}
