import { expect, it } from "vitest";
import registry from "../../shared/localization/registry.json";
import { directionOf, languageCandidates } from "../../shared/localization/languages.ts";
import { loadLocalePack, localeChoices, localePacks } from "./index.ts";
import { knownLocales, resolveLocale } from "../lib/i18n.ts";

it("maps the 69 distinct targets to native resources without offering incomplete drafts", async () => {
  expect(registry).toHaveLength(69);
  for (const field of ["id", "tag", "android", "folder", "ios"] as const) {
    expect(new Set(registry.map(row => row[field])).size, field).toBe(registry.length);
  }
  const names = new Set<string>();
  for (const row of registry) {
    expect(Intl.getCanonicalLocales(row.tag)).toEqual([row.tag]);
    expect(new Intl.Locale(row.tag).maximize().script).toBe(row.script);
    expect(directionOf(row.tag)).toBe(row.dir);
    for (const alias of [row.id, ...row.aliases]) {
      expect(names.has(alias), alias).toBe(false);
      names.add(alias);
      expect(localePacks[alias], alias).toBe(row.shipping ? row.id : undefined);
    }
    if (row.shipping) {
      const choice = localeChoices.find(c => c.code === row.id);
      expect(choice?.search).toEqual(expect.arrayContaining([row.tag, row.english, row.native, ...row.aliases]));
      expect(localePacks[resolveLocale(row.tag, knownLocales())]).toBe(row.id);
      const pack = await loadLocalePack(row.id);
      expect(pack?.["brand.slogan"], row.id).toBeTruthy();
      for (const alias of row.aliases) expect(await loadLocalePack(alias)).toBe(pack);
    } else {
      expect(await loadLocalePack(row.id)).toBeUndefined();
      expect(localeChoices.some(choice => choice.code === row.id)).toBe(false);
    }
  }
});

it("respects explicit scripts and known incompatible regional writing systems", () => {
  for (const tag of ["pa-PK", "pa-Arab", "sr-Latn", "az-IR", "uz-AF", "mn-CN", "kk-CN", "zh-Latn", "en-Arab"]) {
    expect(languageCandidates(tag), tag).toEqual([]);
  }
  expect(resolveLocale("zh_Hant_HK", knownLocales())).toBe("zh-hant");
  expect(resolveLocale("zh-Hans-TW", knownLocales())).toBe("zh");
  expect(resolveLocale("in-ID", knownLocales())).toBe("in");
  expect(directionOf("fa_IR")).toBe("rtl");
  expect(directionOf("iw-IL")).toBe("rtl");
});

it("keeps Chinese script names independent of the saved regional codes", () => {
  for (const [code, label, english] of [
    ["zh", "简体中文", "Simplified Chinese"],
    ["zh-tw", "繁體中文", "Traditional Chinese"],
  ]) {
    const choice = localeChoices.find(row => row.code === code);
    expect(choice).toMatchObject({ label, english });
    expect(choice?.search).toEqual(expect.arrayContaining([label, english]));
  }
});
