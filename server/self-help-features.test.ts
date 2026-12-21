// Modified for StartupBot.
import { describe, expect, it } from "vitest";

import type { AppConfig } from "./config.ts";
import { SELF_HELP_FEATURES, selfHelpFeatureLines } from "./self-help-features.ts";

describe("features that say one line about themselves", () => {
  it("are listed once each, in id order, one short line apiece", () => {
    const ids = SELF_HELP_FEATURES.map((feature) => feature.id);
    expect(ids).toEqual([...new Set(ids)].sort());
    for (const feature of SELF_HELP_FEATURES) expect(feature.line.length, feature.id).toBeLessThan(160);
  });

  it("speak only while they are on", () => {
    const line = (id: string) => SELF_HELP_FEATURES.find(feature => feature.id === id)!.line;
    const lines = (features: AppConfig["features"]) => selfHelpFeatureLines({ features } as AppConfig);
    expect(lines({})).toEqual([line("skillsLibrary")]);
    expect(lines({ skillsLibrary: false })).toEqual([]);
    expect(lines({ skillsLibrary: false, skillReview: true })).toEqual([line("skillReview")]);
    expect(lines({ skillReview: true })).toEqual([line("skillReview"), line("skillsLibrary")]);
    expect(lines({ skillReview: true, skillAuthoring: false })).toEqual([line("skillsLibrary")]);
  });
});
