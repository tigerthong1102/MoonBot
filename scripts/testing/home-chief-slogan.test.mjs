import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const registry = json("../../shared/localization/registry.json");
const copy = json("../../localization/copy/home-chief-slogan.json");
const key = "Build your team of AI Agents";

test("every registered locale preserves the brand and the approved Vietnamese copy", () => {
  assert.deepEqual(Object.keys(copy).sort(), registry.map(row => row.id).sort());
  assert.equal(copy.en, key);
  assert.equal(copy.vi, "Hãy xây dựng đội ngũ AI Agents của bạn");
  for (const { id, dir } of registry) {
    const value = copy[id];
    assert.equal(value.split("AI Agents").length, 2, id);
    assert.equal(value, value.trim().normalize("NFC"), id);
    assert.doesNotMatch(value, /[\p{Cc}\u202a-\u202e\u2066-\u2069\ufffd]/u, id);
    if (id !== "en") assert.notEqual(value, key, id);
    if (dir === "rtl") assert.match(value, /^[\p{Script=Arabic}\p{Script=Hebrew}]/u, id);
  }
});

test("only shipping locales enter the native Home catalog, and match the prepared copy", () => {
  const { localizations } = json("../../ios/App/ChiefAvatar.xcstrings").strings[key];
  const shipping = registry.filter(row => row.shipping);
  assert.deepEqual(Object.keys(localizations).sort(), shipping.map(row => row.ios).sort());
  for (const { id, ios } of shipping) {
    assert.equal(localizations[ios].stringUnit.state, "translated", id);
    assert.equal(localizations[ios].stringUnit.value, copy[id], id);
  }
});

test("Android packages the exact regional vectors and sRGB palettes used on iOS", () => {
  const read = path => readFileSync(new URL(path, import.meta.url));
  const native = read("../../ios/App/RegionalHomeCatalog.json");
  assert.deepEqual(read("../../android/app/src/main/assets/RegionalHomeCatalog.json"), native);
});

test("English Home offers three local designs for each featured country", () => {
  const { designs, featuredByLanguage: { en } } = json("../../ios/App/RegionalHomeCatalog.json");
  assert.deepEqual(en.slice(0, 3), ["GB", "AU", "NZ"]);
  assert.equal(new Set(en).size, en.length);
  for (const code of ["CA", "US", "IE", "ZA"]) assert(en.includes(code));
  for (const code of en) assert.equal(designs.filter(item => item.region === code).length, 3);
});
