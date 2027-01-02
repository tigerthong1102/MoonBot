import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import benefits from "../../cloudflare/billing-live/benefits.json";
import registry from "../../shared/localization/registry.json";

it("matches billing benefits to all 69 registered languages, including staged app languages", () => {
  const languages = registry.map(({ id }) => id === "zh" ? "zh-cn" : id);
  expect(languages).toHaveLength(69);
  expect(Object.keys(benefits).sort()).toEqual(languages.sort());
  for (const [language, labels] of Object.entries(benefits)) {
    expect(labels, language).toHaveLength(6);
    for (const label of labels) expect(label.trim(), language).not.toBe("");
  }
});

it("ships the six Ken PNGs used by the billing cards", () => {
  for (const name of ["mouse", "buffalo", "tiger", "cat", "dragon", "snake"]) {
    const asset = new URL(`../../public/animals/animal-${name}.png`, import.meta.url);
    expect(readFileSync(asset).toString("hex", 0, 8), name).toBe("89504e470d0a1a0a");
  }
});
