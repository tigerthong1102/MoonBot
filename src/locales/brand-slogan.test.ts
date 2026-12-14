import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

it("keeps the StartupBot slogan identical in every desktop, iOS and Android edition", () => {
  const languages = Object.keys(JSON.parse(read("../../shared/app-language-names.json")));
  const english = "Build Your AI Team";
  const ios = JSON.parse(read("../../ios/App/Localizable.xcstrings")).strings[english].localizations;
  const iosCodes: Record<string, string> = { zh: "zh-Hans", "zh-tw": "zh-Hant", "pt-br": "pt-BR" };
  const androidCodes: Record<string, string> = { en: "", id: "-in", "zh-tw": "-zh-rTW", "pt-br": "-pt-rBR" };
  for (const code of languages) {
    const slogan = JSON.parse(read(`./${code}.json`))["brand.slogan"];
    expect(slogan, code).toBeTruthy();
    if (code === "en") expect(slogan).toBe(english);
    if (code === "vi") expect(slogan).toBe("Xây dựng đội ngũ AI của bạn");
    expect(ios[iosCodes[code] ?? code].stringUnit.value, code).toBe(slogan);
    const folder = "values" + (androidCodes[code] ?? "-" + code);
    const file = code === "en" || code === "vi" ? "interface.xml" : "strings.xml";
    const android = read(`../../android/app/src/main/res/${folder}/${file}`);
    expect(android, code).toContain(`<string name="ui_onboardingcopy_welcome_subtitle">${slogan}</string>`);
  }
});
