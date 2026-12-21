import assert from "node:assert/strict";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { Window } from "happy-dom";
import { test } from "vitest";
import { loadLocale, setLocale, t } from "../src/lib/i18n.ts";
import { en, loadLocalePack, localeChoices, localePacks } from "../src/locales/index.ts";
import { validateSourceCatalog, validateTranslationCatalog } from "./generate-locale.mjs";

const load = (path) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));

const desktopLanguages = Object.keys(load("shared/app-language-names.json"));
const translations = desktopLanguages.filter(tag => tag !== "en");

test("English is the source and every app language loads its own desktop pack with complete Ken messages", async () => {
  assert.equal(desktopLanguages[0], "en");
  assert.equal(await loadLocale("xx-XX"), "en");
  assert.deepEqual(validateSourceCatalog(en), []);
  assert.deepEqual(localeChoices.map(item => item.code), desktopLanguages);
  assert.deepEqual([...new Set(Object.values(localePacks))].sort(), [...desktopLanguages].sort());
  const files = readdirSync(new URL("../src/locales/", import.meta.url))
    .filter(file => file.endsWith(".json") && file !== "source-hashes.json").map(file => file.slice(0, -5));
  assert.deepEqual(files.sort(), [...desktopLanguages].sort());
  const keys = Object.keys(en);
  const ken = keys.filter(key => key.startsWith("kenGoal.") || key.startsWith("server.roomCouncil.") ||
    key === "room.kenBoard" || key.startsWith("room.council"));
  assert.ok(ken.length);
  const report = [
    "### Desktop language coverage", "",
    "English is the source and fallback. Counts measure available entries, not translation quality.", "",
    "| Language | Desktop entries | English fallback | Ken entries |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const tag of desktopLanguages) {
    assert.match(tag, /^[a-z]+(?:-[a-z]+)*$/);
    assert.equal(localePacks[tag], tag);
    const pack = await loadLocalePack(tag);
    assert.deepEqual(pack, load("src/locales/" + tag + ".json"), tag);
    if (tag !== "en") assert.deepEqual(validateTranslationCatalog(en, pack, { requireComplete: tag === "vi" || tag === "pt-br" }), [], tag);
    for (const [key, value] of Object.entries(pack)) assert.doesNotMatch(value, /<unk>|ZX[A-Z]QZ/, tag + " / " + key);
    assert.equal(await loadLocale(tag), tag);
    const missing = keys.filter(key => !Object.hasOwn(pack, key));
    const count = keys.length - missing.length;
    for (const key of missing) assert.equal(t(key, { app: "StartupBot" }), en[key].replaceAll("{app}", "StartupBot"), tag + " / " + key);
    for (const key of ken) assert.ok(pack[key]?.trim(), tag + " / " + key);
    report.push(`| ${tag} | ${count}/${keys.length} | ${keys.length - count} | ${ken.length}/${ken.length} |`);
  }
  setLocale("en");
  if (process.env.LOCALE_COVERAGE_REPORT === "1" && process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.join("\n") + "\n");
});

const iosTag = tag => ({ zh: "zh-Hans", "zh-tw": "zh-Hant", "pt-br": "pt-BR" })[tag] ?? tag;
const androidFolder = tag => "values-" + ({ "zh-tw": "zh-rTW", "pt-br": "pt-rBR", id: "in" }[tag] ?? tag);

test("iOS app and share catalogs cover every desktop language and preserve format arguments", () => {
  const formats = (value) => (value.match(/%(?:\d+\$)?(?:lld|ld|@|d|f|s)/g) ?? []).sort();
  for (const file of ["App/Localizable", "ShareExtension/Localizable", "App/PhoneTwin", "App/StartupBotMobile"]) {
    const { sourceLanguage, strings: catalog } = load("ios/" + file + ".xcstrings");
    assert.equal(sourceLanguage, "en", file);
    for (const [english, entry] of Object.entries(catalog)) {
      if (entry.shouldTranslate === false) continue;
      for (const tag of translations) {
        const value = entry.localizations?.[iosTag(tag)];
        const label = [file, tag, english].join(" / ");
        const plural = value?.variations?.plural;
        if (plural) assert.ok(plural.other, label);
        for (const variant of plural ? Object.values(plural) : [value]) {
          const unit = variant?.stringUnit;
          assert.equal(unit?.state, "translated", label);
          assert.ok(unit.value.trim(), label);
          assert.doesNotMatch(unit.value, /<unk>|ZX[A-Z]QZ/, label);
          assert.deepEqual(formats(unit.value), formats(english), label);
        }
      }
    }
  }
});

const standingPermission = {
  "en": "Always allow this tool",
  "de": "Dieses Tool immer zulassen",
  "es": "Permitir siempre esta herramienta",
  "fr": "Toujours autoriser cet outil",
  "hi": "इस टूल को हमेशा अनुमति दें",
  "ja": "このツールを常に許可する",
  "pt-br": "Sempre permitir esta ferramenta",
  "zh": "始终允许使用此工具",
  "zh-tw": "一律允許使用此工具",
  "uk": "Завжди дозволяти використання цього інструмента",
  "vi": "Luôn cho phép dùng công cụ này",
  "tr": "Bu aracın kullanımına her zaman izin ver",
  "pl": "Zawsze zezwalaj na używanie tego narzędzia",
  "ru": "Всегда разрешать использование этого инструмента",
  "it": "Consenti sempre l’uso di questo strumento",
  "ko": "이 도구를 항상 허용",
  "id": "Selalu izinkan alat ini",
  "th": "อนุญาตให้ใช้เครื่องมือนี้เสมอ",
  "fa": "همیشه اجازهٔ استفاده از این ابزار را بدهید"
};

const twinActions = {
  "twin_import_approve": "Approve selected excerpts",
  "twin_profile_export": "Export approved lessons",
  "twin_profile_write": "Save approved lessons to selected file",
  "twin_import_withdraw": "Withdraw imported source",
  "phone_twin_approve": "Approve lesson",
  "phone_twin_withdraw": "Withdraw lesson",
  "twin_profile_pause": "Pause learning and recall",
  "twin_profile_resume": "Resume learning and recall",
  "twin_profile_paused": "Learning and recall are paused.",
  "twin_profile_title": "Twin profile and permissions",
  "phone_twin_title": "On-device AI Twin",
  "twin_import_title": "Import excerpts",
  "twin_import_add": "Add excerpt",
  "twin_profile_review": "Save for review",
  "twin_profile_edit": "Edit answer"
};

const discardLabels = {
  "en": ["Discard import draft", "Discard copies"],
  "de": ["Importentwurf verwerfen", "Kopien verwerfen"],
  "es": ["Descartar borrador de importación", "Descartar copias"],
  "fr": ["Abandonner le brouillon d’importation", "Supprimer les copies"],
  "hi": ["इंपोर्ट का ड्राफ़्ट हटाएँ", "प्रतियाँ हटाएँ"],
  "ja": ["読み込みの下書きを破棄", "コピーを破棄"],
  "pt-br": ["Descartar rascunho de importação", "Descartar cópias"],
  "zh": ["丢弃导入草稿", "丢弃副本"],
  "zh-tw": ["捨棄匯入草稿", "捨棄副本"],
  "uk": ["Відкинути чернетку імпорту", "Видалити копії"],
  "vi": ["Bỏ bản nháp đoạn trích", "Bỏ các bản sao"],
  "tr": ["İçe aktarma taslağını sil", "Kopyaları sil"],
  "pl": ["Odrzuć szkic importu", "Usuń kopie"],
  "ru": ["Удалить черновик импорта", "Удалить копии"],
  "it": ["Scarta la bozza di importazione", "Scarta le copie"],
  "ko": ["가져오기 초안 삭제", "복사본 삭제"],
  "id": ["Buang draf impor", "Buang salinan"],
  "th": ["ทิ้งฉบับร่างการนำเข้า", "ทิ้งสำเนา"],
  "fa": ["حذف پیش‌نویس ورود داده", "حذف نسخه‌های کپی"]
};

const writingHabits = {
  en: "writing habits", de: "Schreibgewohnheiten", es: "hábitos de escritura", fr: "habitudes d’écriture",
  hi: "लिखने की आदतें", ja: "書き方の傾向", "pt-br": "hábitos de escrita", zh: "写作习惯", "zh-tw": "寫作習慣",
  uk: "як ви зазвичай пишете", vi: "thói quen viết", tr: "yazma alışkanlıklarınız", pl: "nawyki pisarskie",
  ru: "привычках при письме", it: "abitudini di scrittura", ko: "글쓰기 습관", id: "kebiasaan menulis",
  th: "นิสัยการเขียน", fa: "عادت‌های نوشتاری",
};

test("Android exposes every desktop language and preserves translated format arguments", async () => {
  const window = new Window();
  try {
    const parser = new window.DOMParser();
    function strings(bundle, locale) {
      const dir = new URL(`../android/app/src/${bundle}/res/${locale}/`, import.meta.url);
      const entries = new Map();
      for (const name of readdirSync(dir).filter(name => name.endsWith(".xml"))) {
        const xml = parser.parseFromString(readFileSync(new URL(name, dir), "utf8"), "application/xml");
        for (const item of xml.querySelectorAll("resources > string")) {
          if (item.getAttribute("translatable") !== "false") entries.set(item.getAttribute("name"), item.textContent);
        }
      }
      return entries;
    }
    const formats = value => (value.match(/%(?:\d+\$)?[sdf]/g) ?? []).sort();
    const ios = load("ios/App/Localizable.xcstrings").strings;
    const actions = load("scripts/mobile-action-labels.test.json");
    assert.deepEqual(Object.keys(actions).sort(), [...desktopLanguages].sort());
    const twin = load("ios/App/PhoneTwin.xcstrings").strings;
    const mobile = load("ios/App/StartupBotMobile.xcstrings").strings;
    assert.equal(strings("main", "values").get("twin_import_discard"), discardLabels.en[0]);
    const disclosure = strings("main", "values").get("ai_twin_disclosure").replace(/%[12]\$s/g, "%@");
    assert.ok(disclosure.includes(writingHabits.en));
    assert.equal(strings("main", "values").get("ui_always_allow_tool"), standingPermission.en);
    const config = readFileSync(new URL("../android/app/src/main/res/xml/locales_config.xml", import.meta.url), "utf8");
    const locales = parser.parseFromString(config, "application/xml").querySelectorAll("locale");
    const tags = [...locales].map(item => item.getAttribute("android:name").toLowerCase());
    assert.equal(tags[0], "en");
    assert.deepEqual(tags.sort(), [...desktopLanguages].sort());
    for (const bundle of ["main", "preview"]) {
      const english = strings(bundle, "values");
      assert.ok(english.size > 0);
      for (const tag of translations) {
        const localized = strings(bundle, androidFolder(tag));
        assert.deepEqual([...localized.keys()].sort(), [...english.keys()].sort(), tag);
        if (bundle === "main") {
          for (const [name, source] of Object.entries(actions.en)) {
            assert.equal(english.get(name), source, name);
            const expected = actions[tag][name];
            assert.equal(localized.get(name), expected, tag + " Android " + name);
            if (name !== "ui_delete_14") {
              const catalog = name.startsWith("phone_twin_") ? twin : ios;
              assert.equal(catalog[source].localizations[iosTag(tag)].stringUnit.value, expected, tag + " iOS " + name);
            }
          }
          for (const [name, source] of Object.entries(twinActions)) {
            assert.equal(english.get(name), source);
            assert.equal(localized.get(name).replaceAll("\\'", "'"), twin[source].localizations[iosTag(tag)].stringUnit.value, tag + " " + name);
          }
          for (const name of ["usage_title", "usage_available", "usage_settled", "usage_pending", "usage_expiry", "usage_byok", "usage_loading", "usage_refresh", "usage_failed"]) {
            const identity = name === "usage_loading" ? "Loading balance and usage" : english.get(name);
            assert.equal(mobile[identity].localizations.en.stringUnit.value, english.get(name), name);
            assert.equal(localized.get(name), mobile[identity].localizations[iosTag(tag)].stringUnit.value, tag + " " + name);
          }
          assert.ok(localized.get("ui_claude_updated_send_your_message_again").includes("Claude"), tag);
          for (const name of ["today_zone", "today_clock", "ui_open_the_chat_to_review_skill_md"]) {
            assert.equal(localized.get(name), ios[english.get(name)].localizations[iosTag(tag)].stringUnit.value, tag + " " + name);
          }
          const zone = localized.get("today_zone").match(/[A-Za-z_]+\/[A-Za-z_]+/)?.[0];
          assert.equal(zone, tag === "vi" ? "Asia/Ho_Chi_Minh" : "Asia/Tokyo", tag);
          assert.doesNotThrow(() => new Intl.DateTimeFormat(tag, { timeZone: zone }), tag);
          assert.ok(localized.get("today_clock").includes("HH:mm"), tag);
          assert.ok(localized.get("pdf_failed").includes("4 MiB"), tag);
          for (const [source, literal] of [
            ["Open the chat to review SKILL.md", "SKILL.md"],
            ["Review the complete SKILL.md", "SKILL.md"],
            ["ElevenLabs is not configured", "ElevenLabs"],
            ["Tailscale connection", "Tailscale"],
          ]) {
            assert.ok(ios[source].localizations[iosTag(tag)].stringUnit.value.includes(literal), tag + " " + literal);
          }
          const [draft, copies] = discardLabels[tag];
          assert.equal(twin[discardLabels.en[0]].localizations[iosTag(tag)].stringUnit.value, draft, tag + " iOS discard draft");
          assert.equal(localized.get("twin_import_discard"), draft, tag + " Android discard draft");
          assert.equal(mobile[discardLabels.en[1]].localizations[iosTag(tag)].stringUnit.value, copies, tag + " iOS discard copies");
          const grant = ios[standingPermission.en].localizations[iosTag(tag)].stringUnit.value;
          assert.equal(grant, standingPermission[tag], tag + " iOS standing permission");
          assert.equal(localized.get("ui_always_allow_tool"), standingPermission[tag], tag + " Android standing permission");
          const notice = ios[disclosure].localizations[iosTag(tag)].stringUnit.value;
          assert.ok(notice.includes(writingHabits[tag]), tag + " AI Twin drafting disclosure");
          assert.equal(localized.get("ai_twin_disclosure").replace(/%[12]\$s/g, "%@").replaceAll("\\'", "'"), notice, tag);
        }
        for (const [name, text] of localized) {
          assert.ok(text.trim(), tag + " " + name);
          assert.doesNotMatch(text, /<unk>|ZX[A-Z]QZ/, tag + " " + name);
          assert.deepEqual(formats(text), formats(english.get(name)), tag + " " + name);
        }
      }
    }
  } finally {
    await window.happyDOM.close();
  }
});

test("Vietnamese setup instructions preserve commands, endpoint paths and configuration identifiers", () => {
  const english = load("src/locales/en.json");
  const vietnamese = load("src/locales/vi.json");
  const literal = /(?<![\w:/.])\/(?:[A-Za-z][A-Za-z0-9_-]*)(?:\/[A-Za-z0-9_-]+)*|\b(?:acknowledgePeerScope|decider\.workersAiAccountId|NAME=value)\b/g;
  for (const [key, source] of Object.entries(english)) {
    for (const match of source.match(literal) ?? []) {
      if (match === "/month") continue;
      assert.ok(vietnamese[key].includes(match), key + " must preserve " + match);
    }
  }
});

test("inbox controls, invitation emails and codes follow every supported app language", () => {
  const tags = Object.keys(load("shared/app-language-names.json"));
  const mail = load("cloudflare/control-plane/src/inbox-mail-text.json");
  const reference = load("src/locales/en.json");
  const keys = Object.keys(reference).filter(key => key.startsWith("personalInbox."));
  const args = value => (value.match(/\{\w+\}/g) ?? []).sort();
  assert.deepEqual(Object.keys(mail).sort(), [...tags].sort());
  for (const file of ["index.html", "inbox.js", "inbox-safety.js", "group-controls.js", "group-bots.js"]) {
    const source = readFileSync(new URL("../cloudflare/control-plane/inbox/public/" + file, import.meta.url), "utf8");
    for (const [, key] of source.matchAll(/"(personalInbox\.\w+)"/g)) assert.ok(reference[key], file + ": " + key);
  }
  for (const tag of tags) {
    const catalog = load("src/locales/" + tag + ".json");
    for (const key of keys) {
      assert.ok(catalog[key]?.trim(), tag + ": " + key);
      if (!["zh","zh-tw","ja"].includes(tag)) assert.doesNotMatch(catalog[key], /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u, tag + ": " + key);
      assert.deepEqual(args(catalog[key]), args(reference[key]), tag + ": " + key);
    }
    for (const key of Object.keys(mail.en)) assert.equal(mail[tag][key], catalog["personalInbox." + key]);
  }
});
