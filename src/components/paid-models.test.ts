import { expect, it } from "vitest";
import { loadLocale } from "@/lib/i18n";
import { autoRoute, modelMatcher, modelSearchHint, planRemaining, popularModels, rankedModels } from "./paid-models";

it("distinguishes a small usable balance from exhaustion in the plan and settings", async () => {
  await loadLocale("en");
  expect(planRemaining(0, "en", "percent")).toBe("0%");
  expect(planRemaining(0.00455, "en", "left")).toBe("<0.01% left");
  expect(planRemaining(0.01, "en", "left")).toBe("0.01% left");
  for (const [value, expected] of [[0.175, "0.18%"], [1.005, "1.01%"], [99.975, "99.98%"]] as const) {
    expect(planRemaining(value, "en", "percent")).toBe(expected);
    expect(planRemaining(value, "en", "left")).toBe(expected + " left");
  }
  expect(planRemaining(0.000001, "vi", "percent")).toBe("<0,01%");
  try {
    await loadLocale("tr");
    expect(planRemaining(0.00455, "tr", "left")).toBe("<%0,01 kaldı");
    expect(planRemaining(0.00455, "tr", "percent")).toBe("<%0,01");
    await loadLocale("fa");
    expect(planRemaining(0.00455, "fa", "percent")).toBe("\u2066<۰٫۰۱٪\u2069");
    const tiny = planRemaining(0.00455, "fa", "left");
    expect(tiny).toContain("\u2066<" + (0.01).toLocaleString("fa") + "٪\u2069");
    expect(tiny).not.toContain("left");
  } finally { await loadLocale("en"); }
});

it("keeps the featured shortcuts stable, available only once, and every other route searchable", () => {
  const offered = Array.from({ length: 523 }, (_, i) => "test/model-" + i);
  const ordered = [...popularModels.keys()];
  expect(ordered).toHaveLength(16);
  expect(ordered.slice(0,10).map(id => id.split("/")[0])).toEqual([
    "openai", "openai", "openai", "anthropic", "anthropic", "anthropic", "google", "google", "google", "deepseek",
  ]);
  expect(ordered[9]).toBe("deepseek/deepseek-v4.1-flash-1214");
  expect(new Set(ordered.map(id=>id.split("/")[0])).size).toBe(10);
  for (const [provider, expected] of Object.entries({ openai: 3, anthropic: 3, google: 3, deepseek: 1 })) {
    expect(ordered.filter(id => id.startsWith(provider + "/"))).toHaveLength(expected);
  }
  const input = [autoRoute, ...offered, ...[...ordered].reverse(), ...ordered, autoRoute];
  const {auto, top, rest} = rankedModels(input);
  expect(auto).toBe(true);
  expect(top).toEqual(ordered);
  expect(rest).toEqual(offered.sort());
  expect(rankedModels([ordered[3]])).toEqual({auto:false,top:[ordered[3]],rest:[]});
});

it("finds aliases and versions in any word order without inventing offers", () => {
  const all = [autoRoute, ...popularModels.keys(), "openai/gpt-4.1-mini"];
  expect(all.filter(modelMatcher("ChatGPT-6.2"))).toEqual(["openai/gpt-6.2-sol"]);
  expect(all.filter(modelMatcher("ChatGPT Terra"))).toEqual(["openai/gpt-6.1-terra"]);
  expect(all.filter(modelMatcher("chatgpt"))).toHaveLength(4);
  expect(all.filter(modelMatcher("1214 flash deepseek"))).toEqual(["deepseek/deepseek-v4.1-flash-1214"]);
  expect(all.filter(modelMatcher("Claude 5.2"))).toEqual(["anthropic/claude-fable-5.2"]);
  expect(all.filter(modelMatcher("gemini 4"))).toHaveLength(3);
  expect(all.filter(modelMatcher("Smart Auto"))).toEqual([autoRoute]);
  expect(all.filter(modelMatcher("gemini 9"))).toEqual([]);
});

it("counts the distinct manual offer, without the router or unavailable directory", async () => {
  const offers = [autoRoute, "a/a", "a/a", "b/b", "c/c", autoRoute];
  await loadLocale("vi");
  expect(modelSearchHint(offers, "vi", "Tìm")).toBe("Tìm trong 3 mô hình");
  await loadLocale("en");
  expect(modelSearchHint(["a/a"], "en", "Find")).toBe("Search 1 model");
  expect(modelSearchHint(offers, "de", "Suchen")).toBe("Suchen · 3");
  await loadLocale("de");
  expect(modelSearchHint(offers, "de", "Suchen")).toBe("3 Modelle durchsuchen");
  expect(modelSearchHint(["a/a"], "de", "Suchen")).toBe("1 Modell durchsuchen");
  await loadLocale("en");
  expect(modelSearchHint(offers, "de", "Suchen")).toBe("Suchen · 3");
  expect(modelSearchHint([autoRoute], "vi", "Tìm")).toBe("Tìm");
  for (const term of ["検索", "?!", "中文"]) expect(offers.filter(modelMatcher(term))).toEqual([]);
  expect(["z/候補"].filter(modelMatcher("候補"))).toEqual(["z/候補"]);
});
