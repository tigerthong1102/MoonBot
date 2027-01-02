// Modified for StartupBot.
const fs = require("node:fs");
const path = require("node:path");

const LOCALES_DIR = path.join(__dirname, "..", "src", "locales");
const LOCALE_FILE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*\.json$/;
const SOURCE_HASHES = "source-hashes.json";
const ENGLISH = "en";
const registry = require("../shared/localization/registry.json");
const LOCALE_ALIASES = Object.freeze(Object.fromEntries(
  registry.filter(row => row.shipping).flatMap(({ id, aliases }) => aliases.map(alias => [alias, id])),
));
const PAGE_CONSENT_KEYS = [
  "pageReview.owner", "pageReview.public", "pageReview.version", "pageReview.mark",
  "pageReview.grant", "pageReview.grantNote", "pageReview.reviewNote",
  "privatePublish.grant", "privatePublish.grantNote", "privatePublish.confirmNote", "privatePublish.publish",
];
const SHARED_KEYS = new Set([...PAGE_CONSENT_KEYS, "skills.library.title", "personalInbox.messages", "publishedApps.card.preview", "settings.general.privacy", "alwaysOn.next", "sidebar.tools", "personalInbox.conversations", "sidebar.search", "sidebar.profile.you", "chat.find.noResults", "rail.rename", "sidebar.bot.pin", "sidebar.bot.unpin", "task.archive", "task.archived", "task.unarchive", "chat.export.copyConversation", "chat.copyMessageDone", "chat.copyMessageFailed", "commandAllowlist.provider", "model.simple.model", "server.teammates.room", "studio.question", "automations.fix.answer", "inbox.action.next", "personalInbox.reviewedTerms", "personalInbox.confirmGeneration", "personalInbox.allowGeneration", "personalInbox.reviewGenerated", "personalInbox.publishReviewed", "place.local", "rail.thisComputer", "rail.thisMac", "rail.thisPc", "rail.remove", "cloudHome.tryAgain", "computer.windows.start", "mcp.turnOn", "cloudSetup.myCloud", "computer.badge.local", "room.aBot", "personalInbox.direct", "personalInbox.group", "personalInbox.exactAll", "personalInbox.exactConsent", "personalInbox.exactRetention", "personalInbox.generatedTitle", "personalInbox.generatedTerms", "personalInbox.generatedOngoingTerms", "personalInbox.generatedAllDirect", "personalInbox.generatedAllGroups", "personalInbox.generatedOffer", "personalInbox.exactOffer", "personalInbox.personalizedScope", "personalInbox.temporaryLesson", "personalInbox.currentOnly", "personalInbox.shareLesson", "personalInbox.nextLesson", "personalInbox.releasedAnswer", "personalInbox.ownerReview", "personalInbox.formatplain", "personalInbox.formatshort", "personalInbox.formatlist", "activity.to"]);
const COMPANY_CONTROLS = new Map([
  ["browserCompany.unavailable", "opc_disabled"],
  ["browserCompany.export", "export"],
  ["browser.page.chooseFile", "chooseFile"],
  ["common.undo", "undoFile"],
  ["common.saved", "registrationSaved"],
  ["kenGoal.draft", "registrationDraft"],
  ["settings.search", "search"],
  ["settings.aiTwin.paused", "paused"],
  ["browserCompany.delete", "delete"],
  ["common.cancel", "cancel"],
  ["memory.discard", "discard"],
]);
const kept = (key) => key.startsWith("mobileChat.") || key.startsWith("native.") || key.startsWith("kenGoal.") || key.startsWith("personalInbox.groupMission") || key.startsWith("teamMove.") || SHARED_KEYS.has(key) || COMPANY_CONTROLS.has(key);

/** Security: a language is only ever a pack file listed here; a code from a page never reaches a path unchecked. */
function localeCodes(dir = LOCALES_DIR, files = fs) {
  try {
    return new Set(files.readdirSync(dir).filter((name) => LOCALE_FILE.test(name) && name !== SOURCE_HASHES).map((name) => name.slice(0, -".json".length)));
  } catch {
    return new Set();
  }
}

function resolveLanguage(tag, codes) {
  if (typeof tag !== "string") return null;
  let candidate = tag.trim().toLowerCase().replaceAll("_", "-");
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(candidate)) return null;
  const [language, part] = candidate.split("-");
  const targets = registry.filter(row => row.id === language || row.tag.split("-")[0] === language);
  if (part?.length === 4 && targets.length && !targets.some(row => row.script.toLowerCase() === part)) return null;
  if (/^(?:pa-pk|az-ir|uz-af|mn-cn|kk-cn)(?:-|$)/.test(candidate)) return null;
  while (candidate) {
    const code = Object.hasOwn(LOCALE_ALIASES, candidate) ? LOCALE_ALIASES[candidate] : candidate;
    if (codes.has(code)) return code;
    const cut = candidate.lastIndexOf("-");
    if (cut < 0) break;
    candidate = candidate.slice(0, cut);
  }
  return null;
}

function readPack(dir, code, files) {
  try {
    const all = JSON.parse(files.readFileSync(path.join(dir, `${code}.json`), "utf8"));
    return Object.fromEntries(Object.entries(all).filter(([key, value]) => kept(key) && typeof value === "string"));
  } catch {
    return {};
  }
}

function fill(template, params) {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(params, name) ? String(params[name]) : match));
}

const intlTagOf = (code) => code.split("-").map((part, index) => (index === 0 ? part
  : part.length === 2 ? part.toUpperCase() : part.length === 4 ? part[0].toUpperCase() + part.slice(1) : part)).join("-");

function createNativeText({ dir = LOCALES_DIR, saved = null, system = () => "", files = fs } = {}) {
  let codes = null;
  const available = () => (codes ??= localeCodes(dir, files));
  const packs = new Map();
  const pack = (code) => {
    if (!packs.has(code)) {
      if (packs.size >= 3) packs.delete([...packs.keys()].find(key => key !== ENGLISH));
      packs.set(code, readPack(dir, code, files));
    }
    return packs.get(code);
  };
  const systemTag = () => {
    try { return String(system() ?? ""); } catch { return ""; }
  };
  let chosen = resolveLanguage(saved, available()), shown = null;
  // With nothing picked, the language the window's page shows (follow), so menus never read in another one beside it.
  const language = () => chosen ?? shown ?? resolveLanguage(systemTag(), available()) ?? ENGLISH;
  const intlTag = () => {
    const code = language(), tag = systemTag();
    if (tag && resolveLanguage(tag, available()) === code) {
      try { return Intl.getCanonicalLocales(tag)[0]; } catch {}
    }
    return intlTagOf(code);
  };
  return {
    language,
    t(key, params) {
      const own = pack(language())[key];
      return fill(own ?? pack(ENGLISH)[key] ?? key, params);
    },
    set(code) {
      const before = language();
      chosen = resolveLanguage(code, available());
      return language() !== before;
    },
    /** The window's page shows `code`: main's words follow it while nothing is picked. True when they change. */
    follow(code) {
      const before = language();
      shown = resolveLanguage(code, available());
      return language() !== before;
    },
    intlTag,
    listFormat(names) {
      if (language() !== ENGLISH) return new Intl.ListFormat(intlTag(), { type: "conjunction" }).format(names);
      return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
    },
  };
}

const englishText = createNativeText({ saved: ENGLISH });

const listed = new Map();
function nativeLanguage(code, dir = LOCALES_DIR) {
  if (!listed.has(dir)) listed.set(dir, localeCodes(dir));
  return resolveLanguage(code, listed.get(dir));
}

function kenLabels(tag) {
  const labels = (code) => {
    const pack = readPack(LOCALES_DIR, code, fs);
    const fields = Object.fromEntries(Object.entries(pack).filter(([key]) => key.startsWith("kenGoal.")));
    for (const [key, action] of COMPANY_CONTROLS) {
      if (pack[key]) fields["kenGoal.company." + action] = pack[key];
    }
    if (pack["native.company.previewLanguage"]) fields["kenGoal.company.prompt"] = pack["native.company.previewLanguage"];
    if (pack["native.common.cancel"]) fields["kenGoal.company.cancel"] = pack["native.common.cancel"];
    return fields;
  };
  const selected = nativeLanguage(tag);
  const result = { en: labels("en"), vi: labels("vi") };
  if (selected && !Object.hasOwn(result, selected)) result[selected] = labels(selected);
  return result;
}

module.exports = { kenLabels, LOCALE_ALIASES, LOCALES_DIR, createNativeText, englishText, nativeLanguage, resolveLanguage };
