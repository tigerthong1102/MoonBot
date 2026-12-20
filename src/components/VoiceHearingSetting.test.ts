import { describe, expect, it } from "vitest";
import { hearingConfigShape } from "../../server/tts/hearing-config";
import { HEAR_LANGUAGES, hearingCode, languageOptions } from "./VoiceHearingSetting";

describe("languageOptions", () => {
  it("offers the listed languages once each", () => {
    const codes = languageOptions("es").map((option) => option.code);
    expect(codes).toHaveLength(HEAR_LANGUAGES.length);
    expect(codes.filter((code) => code === "es")).toHaveLength(1);
  });

  it("adds a saved language the list does not offer, so the picker shows it", () => {
    expect(languageOptions("cy").map((option) => option.code)).toContain("cy");
    expect(languageOptions("spa").map((option) => option.code)).toContain("spa");
  });

  it("adds nothing for automatic detection", () => {
    expect(languageOptions("")).toHaveLength(HEAR_LANGUAGES.length);
  });
});

it.each([["zh-TW", "Traditional Chinese"], ["zh-CN", "Simplified Chinese"], ["zh_Hans", "Simplified Chinese"], ["zh-SG", "Simplified Chinese"]])(
  "uses Chinese script names for the saved speech locale %s", (code, name) => {
    const options = languageOptions(code);
    expect(options.filter(option => option.name === name)).toEqual([{ code, name }]);
    expect(options).toHaveLength(HEAR_LANGUAGES.length);
    expect(hearingConfigShape.hearLanguage.parse(hearingCode(code))).toBe("zh");
  },
);

it("keeps the spoken language independent of the writing system", () => {
  expect(languageOptions().find(option => option.code === "zh")?.name).toBe("Chinese");
  for (const code of [...HEAR_LANGUAGES, "", "spa"]) {
    expect(hearingConfigShape.hearLanguage.parse(hearingCode(code))).toBe(code);
  }
});
