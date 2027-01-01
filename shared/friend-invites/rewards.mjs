import { edition } from "../browser-edition.mjs";
import registry from "../localization/registry.json" with { type: "json" };
import copy from "./referral-dashboard.json" with { type: "json" };

export function referralLabels(locale) {
  const id = edition(typeof locale === "string" && locale.length <= 128 ? locale : "en");
  const { tag, dir } = registry.find(row => row.id === id);
  const { dashboard, commission, earned, balance, firstMinimum, noMinimum, payoutRequirements, freeNote, settled, held } = copy[id];
  return { tag, dir, dashboard, commission, earned, balance, firstMinimum, noMinimum, payoutRequirements, freeNote, settled, held };
}
