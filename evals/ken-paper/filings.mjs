import { setTimeout as sleep } from "node:timers/promises";

export const issuers = {
  MSFT: "0000789019",
  GOOGL: "0001652044",
  JPM: "0000019617",
  COST: "0000909832",
  XOM: "0002115436",
};
const tags = [
  "NetIncomeLoss",
  "RevenueFromContractWithCustomerExcludingAssessedTax",
  "Revenues",
  "NetCashProvidedByUsedInOperatingActivities",
];
const days = (a, b) => (Date.parse(a) - Date.parse(b)) / 86400000;
export function comparable(rows, asOf) {
  const filed = rows
    .filter(
      (r) =>
        ["10-K", "10-Q"].includes(r.form) &&
        r.filed < asOf &&
        r.end <= r.filed &&
        days(r.end, r.start) > 0 &&
        Number.isFinite(r.val) &&
        /^\d{10}-\d{2}-\d{6}$/.test(r.accn),
    )
    .sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed));
  for (const r of filed) {
    const span = days(r.end, r.start);
    if (!((span >= 80 && span <= 100) || (span >= 350 && span <= 375))) continue;
    const prior = filed.find(
      (p) =>
        p.accn === r.accn &&
        Math.abs(days(r.end, p.end) - 365) <= 8 &&
        Math.abs(span - days(p.end, p.start)) <= 7,
    );
    if (prior && days(asOf, r.end) <= (span > 350 ? 470 : 155))
      return {
        period: span > 350 ? "year" : "quarter",
        from: r.start,
        through: r.end,
        filed: r.filed,
        accn: r.accn,
        usd: r.val,
        priorThrough: prior.end,
        priorUSD: prior.val,
        yoyPct: prior.val > 0 ? +(100 * (r.val / prior.val - 1)).toFixed(2) : null,
      };
  }
  return null;
}
export async function filings(keys, asOf) {
  const facts = {};
  for (const k of keys.filter((k) => Object.hasOwn(issuers, k))) {
    const url = "https://data.sec.gov/api/xbrl/companyfacts/CIK" + issuers[k] + ".json";
    try {
      const r = await fetch(url, {
        headers: { "User-Agent": "StartupBot Internal Paper Research support@startupbot.ai" },
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) throw Error("No filing");
      const entity = await r.json();
      if (Number(entity.cik) !== Number(issuers[k])) throw Error("Mismatched issuer");
      const values = {};
      for (const tag of tags) {
        const fact = comparable(entity.facts["us-gaap"][tag]?.units?.USD ?? [], asOf);
        if (fact) values[tag] = fact;
      }
      facts[k] = { url, issuer: entity.entityName, values };
    } catch {
      facts[k] = { url, unavailable: true };
    }
    await sleep(330);
  }
  return facts;
}
