import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { issuers } from "./filings.mjs";

const accession = /^\d{10}-\d{2}-\d{6}$/;
const days = (a, b) => (Date.parse(a) - Date.parse(b)) / 86400000;
const ref = (cik, accn) =>
  "https://www.sec.gov/Archives/edgar/data/" + Number(cik) + "/" + accn.replaceAll("-", "") + "/";
export function years(facts, cik, asOf, limit = 10) {
  const tags = facts.facts["us-gaap"];
  const net = tags.NetIncomeLoss?.units.USD ?? [];
  const reported = net.filter(
    (r) =>
      r.form === "10-K" &&
      ["FY", "Q4"].includes(r.fp) &&
      r.filed < asOf &&
      accession.test(r.accn) &&
      days(r.filed, r.end) >= 0 &&
      days(r.filed, r.end) < 180 &&
      days(r.end, r.start) >= 350 &&
      days(r.end, r.start) <= 375,
  );
  const sorted = reported.sort((a, b) => a.end.localeCompare(b.end));
  return [...new Map(sorted.map((r) => [r.end, r])).values()].slice(-limit).map((row) => {
    const get = (name, instant = false, unit = "USD") =>
      tags[name]?.units[unit]?.find(
        (t) =>
          t.form === "10-K" &&
          t.accn === row.accn &&
          t.end === row.end &&
          (instant ? !t.start : t.start === row.start),
      )?.val ?? null;
    const revTag = [
      "Revenues",
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "SalesRevenueNet",
    ].find((tag) => get(tag) !== null);
    const operating = get("NetCashProvidedByUsedInOperatingActivities");
    const cashFlow = operating ?? get("NetCashProvidedByUsedInOperatingActivitiesContinuingOperations");
    const capex = get("PaymentsToAcquirePropertyPlantAndEquipment");
    return {
      start: row.start,
      end: row.end,
      form: row.form,
      filed: row.filed,
      accn: row.accn,
      index: ref(cik, row.accn) + row.accn + "-index.html",
      revenue: revTag ? get(revTag) : null,
      revTag: revTag ?? null,
      operatingIncome: get("OperatingIncomeLoss"),
      net: row.val,
      eps: get("EarningsPerShareDiluted", false, "USD/shares"),
      assets: get("Assets", true),
      equity: get("StockholdersEquity", true),
      longDebt: get("LongTermDebt", true),
      cash: get("CashAndCashEquivalentsAtCarryingValue", true),
      cashFlow,
      capex,
      cashFlowScope: operating === null ? "continuing" : "total",
      dilutedShares: get("WeightedAverageNumberOfDilutedSharesOutstanding", false, "shares"),
      fcfProxy: cashFlow !== null && capex !== null ? cashFlow - capex : null,
      dividends: get("PaymentsOfDividends"),
      repurchases: get("PaymentsForRepurchaseOfCommonStock"),
      shareComp: get("ShareBasedCompensation"),
      creditProvision: get("ProvisionForLoanLeaseAndOtherLosses"),
      netInterest: get("InterestIncomeExpenseNet"),
    };
  });
}
async function request(url, json = false, retry = 1) {
  await sleep(300);
  const r = await fetch(url, {
    headers: { "User-Agent": "StartupBot Internal Paper Research support@startupbot.ai" },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok && r.status >= 500 && retry) {
    await sleep(1600);
    return request(url, json, retry - 1);
  }
  assert.ok(r.ok, "EDGAR HTTP " + r.status + " " + url);
  return json ? r.json() : r.text();
}
function excerpts(raw, topics, size) {
  const plain = raw
    .replace(/<(script|style|ix:header)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(?:160|8217|xA0);|&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  const sections = [];
  for (const topic of topics) {
    const matches = [...plain.matchAll(topic)].filter((x) => x.index > 1000 && x.index < plain.length - 200);
    const offset = matches.find(
      (x) => !/(?:page [0-9]+|table of contents|\.{3})/i.test(plain.slice(x.index, x.index + 160)),
    )?.index;
    if (offset !== undefined && !sections.some((t) => Math.abs(offset - t.at) < size / 2))
      sections.push({ at: offset, text: plain.slice(offset - 160, offset + size) });
  }
  return sections.map((v) => v.text);
}
const fundamentals = [
  /our business|business overview|princip(al|ally) engaged|business description|business model|operations include|operating segments/gi,
  /compet(e|ition|itive)/gi,
  /market share|customer loyalty|switching costs|retention|brand recognition|pricing power/gi,
  /(?:artificial intelligence|substitution|disruptive|alternative technologies|competing technologies|technological change)/gi,
  /liquidity and capital resources|cash flows from operating|capital expenditures/gi,
  /material weakness|critical audit matters|impairment loss|nonperforming|charge-offs/gi,
  /management.s discussion|results of operations/gi,
  /litigation|regulatory risk|antitrust/gi,
  /founded|founder|incorporated in|established in|successor to/gi,
];
const governance = [
  /founder|co-founder/gi,
  /chief executive officer/gi,
  /executive compensation|incentive compensation/gi,
  /independent directors|lead independent/gi,
  /succession/gi,
  /beneficial ownership|voting power/gi,
  /related (?:party|person)|conflicts of interest/gi,
];
async function annualText(cik, r, latest) {
  const index = await request(r.index);
  const href = index.match(/href="(?:\/ix\?doc=)?(\/Archives\/edgar\/data\/\d+\/\d+\/[\w.-]+\.html?)"/i)?.[1];
  assert.ok(href && ("https://www.sec.gov" + href).startsWith(ref(cik, r.accn)), "Missing primary document");
  const url = "https://www.sec.gov" + href;
  const text = excerpts(
    await request(url),
    latest ? fundamentals : [fundamentals[1], fundamentals[3], fundamentals[4], fundamentals[5]],
    latest ? 1250 : 500,
  );
  return { url, text };
}
export function coverage(rows, asOf, young = false) {
  return (
    rows.length > 0 &&
    (rows.length >= 5 || young) &&
    rows.every(
      (r, i) =>
        r.filed < asOf &&
        (!i || (days(r.end, rows[i - 1].end) >= 350 && days(r.end, rows[i - 1].end) <= 375)) &&
        [r.net, r.assets, r.equity, r.cashFlow, r.revenue].every(Number.isFinite) &&
        r.text?.length >= 1,
    ) &&
    days(asOf, rows.at(-1).end) < 470
  );
}
export function amendmentsClear(filings) {
  return ["10-K", "10-Q"].every(
    (form) => !filings[form + "/A"] || (filings[form] && filings[form + "/A"].date < filings[form].date),
  );
}

function reportText(raw) {
  const text = raw
    .replace(/<(script|style|ix:header)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(?:160|8217|xA0);|&nbsp;/gi, " ")
    .replace(/&amp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  assert.ok(text.length >= 80, "Unusable current report");
  return text;
}

function exhibitEvidence(text) {
  if (text.length <= 2000) return { text };
  const sections = [text.slice(0, 800)];
  const terms = [
    /impairment|non.reliance|going concern|defaulted|restatement|insolvency|material weakness|bankruptcy/i,
    /interest rate|maturity date|liquidity|net income|diluted|million|billion|% notes/i,
  ];
  for (const term of terms) {
    const offset = text.slice(650).search(term);
    if (offset >= 0) sections.push(text.slice(offset + 525, offset + 1075));
  }
  return { excerpted: true, characters: text.length, text: sections.join(" […] ") };
}

// Match EDGAR's document list, not arbitrary links from inside the filing.
export async function currentReports(rows, cik, since, asOf, read = request) {
  const reports = [];
  let budget = 84000;
  for (const [i, form] of rows.form.entries()) {
    const date = rows.filingDate[i];
    if (!["8-K", "8-K/A"].includes(form) || date < since || date >= asOf) continue;
    const accn = rows.accessionNumber[i],
      name = rows.primaryDocument[i];
    assert.ok(
      accession.test(accn) && /^[\w.-]+\.html?$/i.test(name) && reports.length < 12,
      "Check current filings manually",
    );
    const base = ref(cik, accn),
      index = base + accn + "-index.html";
    const html = await read(index);
    const documents = html.match(/<table\b[^>]*summary="Document Format Files"[^>]*>[\s\S]*?<\/table>/i)?.[0];
    assert.ok(documents?.includes("/" + name + '"'), "Unverified filing index");
    const url = base + name;
    const text = reportText(await read(url));
    budget -= text.length;
    const exhibits = [];
    for (const [row] of documents.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const type = row.match(/<td\b[^>]*>\s*(EX-[\w.-]+)\s*<\/td>/i)?.[1];
      if (!type || /^EX-(?:101|104)(?:\.|$)/i.test(type)) continue;
      const href = row.match(
        /href="(?:\/ix\?doc=)?(\/Archives\/edgar\/data\/\d+\/\d+\/[\w.-]+\.(?:html?|txt))"/i,
      )?.[1];
      assert.ok(
        href && ("https://www.sec.gov" + href).startsWith(base) && exhibits.length < 10,
        "Review current exhibit manually",
      );
      const link = "https://www.sec.gov" + href;
      const content = exhibitEvidence(reportText(await read(link)));
      budget -= content.text.length;
      exhibits.push({ type, url: link, ...content });
    }
    assert.ok(budget >= 0, "Current reports exceed review window");
    reports.push({ accn, form, date, index, url, text, exhibits });
  }
  return reports;
}

export async function collect(store, ticker, asOf, limit = 10) {
  z.iso.date().parse(asOf);
  assert.ok(/^[A-Z0-9]{1,10}$/.test(ticker));
  const cik =
    issuers[ticker] ??
    String(
      Object.values(await request("https://www.sec.gov/files/company_tickers.json", true)).find(
        (r) => r.ticker === ticker,
      )?.cik_str,
    ).padStart(10, "0");
  assert.ok(/^\d{10}$/.test(cik));
  const key = ticker + "-" + asOf + "-history.json";
  if (
    store.has(key) &&
    store.get(key).limit === limit &&
    store.get(key).amendmentCheck &&
    Array.isArray(store.get(key).currentReports)
  )
    return store.get(key);
  const data = await request("https://data.sec.gov/api/xbrl/companyfacts/CIK" + cik + ".json", true);
  const sub = await request("https://data.sec.gov/submissions/CIK" + cik + ".json", true);
  assert.ok(
    Number(sub.cik) === Number(cik) && Number(data.cik) === Number(cik) && sub.tickers.includes(ticker),
  );
  let recent = sub.filings.recent;
  let yearsData = years(data, cik, asOf, limit);
  const succession =
    ticker === "XOM" && asOf > "2026-07-01"
      ? "https://www.sec.gov/Archives/edgar/data/2115436/000119312526291990/d71068d8k12b.htm"
      : null;
  if (succession) {
    assert.ok(/successor registrant of ExxonMobil/i.test(await request(succession)));
    const prior = "0000034088";
    const oldFacts = await request("https://data.sec.gov/api/xbrl/companyfacts/CIK" + prior + ".json", true);
    const oldSub = await request("https://data.sec.gov/submissions/CIK" + prior + ".json", true);
    assert.ok(Number(oldFacts.cik) === Number(prior) && Number(oldSub.cik) === Number(prior));
    const past = years(oldFacts, prior, "2026-07-01", limit);
    yearsData = [...past, ...yearsData.filter((x) => x.end > "2026-07-01")].slice(-limit);
    recent = Object.fromEntries(
      Object.keys(recent).map((key) => [key, [...recent[key], ...oldSub.filings.recent[key]]]),
    );
  }
  const filings = {};
  const latest = (form) => recent.form.findIndex((value, i) => value === form && recent.filingDate[i] < asOf);
  for (const form of ["10-Q", "10-Q/A", "DEF 14A", "S-1", "10-K/A", "10-K"]) {
    const i = latest(form);
    if (i < 0) continue;
    const accn = recent.accessionNumber[i],
      name = recent.primaryDocument[i];
    assert.ok(accession.test(accn) && /^[\w.-]+\.html?$/i.test(name));
    const issuer = succession && i >= sub.filings.recent.form.length ? "0000034088" : cik;
    const url = ref(issuer, accn) + name;
    const date = recent.filingDate[i];
    if (form === "10-K" || form.endsWith("/A")) {
      filings[form] = { date, url, accn };
      continue;
    }
    const text = excerpts(await request(url), form === "10-Q" ? fundamentals : governance, 950);
    filings[form] = { date, url, accn, text };
  }
  for (const [i, r] of yearsData.entries()) {
    const latestYear = i === yearsData.length - 1;
    const cache = "sec-" + ticker + "-" + r.accn + (latestYear ? "-full" : "") + ".json";
    if (!store.has(cache))
      store.put(
        cache,
        await annualText(succession && r.filed < "2026-07-01" ? "0000034088" : cik, r, latestYear),
      );
    Object.assign(r, store.get(cache));
  }
  const current = filings["10-K"],
    proxy = filings["DEF 14A"];
  const young =
    yearsData.length < 5 &&
    !!filings["S-1"]?.text.length &&
    days(asOf, filings["S-1"].date) < 1827 &&
    recent.form.filter((t, i) => t === "10-K" && recent.filingDate[i] < asOf).length === yearsData.length &&
    sub.filings.files.length === 0;
  const complete =
    coverage(yearsData, asOf, young) &&
    current?.accn === yearsData.at(-1)?.accn &&
    !!proxy?.text.length &&
    days(asOf, proxy.date) <= 450 &&
    amendmentsClear(filings);
  const since = [current?.date, filings["10-Q"]?.date].filter(Boolean).sort().at(-1);
  const events = since ? await currentReports(sub.filings.recent, cik, since, asOf) : [];
  const dossier = {
    currentReports: events,
    ticker,
    asOf,
    limit,
    amendmentCheck: true,
    succession,
    issuer: sub.name,
    industry: sub.sicDescription,
    sic: sub.sic,
    young,
    complete,
    filings,
    years: yearsData,
  };
  store.put(key, dossier);
  return dossier;
}
const origins = {
  MSFT: {
    text: "Microsoft started in 1975 with Bill Gates and Paul Allen.",
    url: "https://news.microsoft.com/about/",
  },
  GOOGL: {
    text: "Larry Page and Sergey Brin created Google in 1998. Distinguish the operating business from its later parent Alphabet.",
    url: "https://about.google/company-info/our-story/",
  },
  COST: {
    text: "Jim Sinegal and Jeff Brotman co-founded Costco in Seattle in 1983. Distinguish this from the earlier history of Price Club.",
    url: "https://www.costco.com/f/-/about",
  },
  JPM: {
    text: "The Manhattan Company in 1799 is an early predecessor. Modern JPMorganChase combines many legacy banks, not one founder-led startup.",
    url: "https://www.jpmorganchase.com/about/our-history",
  },
  XOM: {
    text: "Exxon and Mobil combined in 1999. Distinguish their industrial history from the 2026 change of parent.",
    url: "https://corporate.exxonmobil.com/who-we-are/our-global-organization/our-history",
  },
};
const specific = [
  /renewal rate|membership fees|member households|executive members/gi,
  /artificial intelligence|generative AI|AI infrastructure|AI products|accelerators/gi,
  /data center|datacenter|depreciable (life|lives)|useful lives of/gi,
  /capital investments|property and equipment|operating lease liabilities/gi,
  /cash flows from operating activities|operating cash flows/gi,
  /stock-based compensation|share-based compensation/gi,
  /net charge-offs|nonperforming assets|credit losses/gi,
  /CET1 capital|common equity tier 1/gi,
  /oil-equivalent|proved reserves|upstream earnings/gi,
  /transition risk|energy transition|carbon capture/gi,
  /revenue recognition|critical accounting estimates|material weakness/gi,
  /debt maturities|contractual obligations|purchase obligations/gi,
];
export async function supplementHistory(s, d) {
  const cache =
    "context-" + d.ticker + "-" + d.years.at(-1).accn + "-" + (d.filings["10-Q"]?.accn ?? "none") + ".json";
  if (s.has(cache)) return s.get(cache);
  const documents = [];
  for (const r of [d.years.at(-1), d.filings["10-Q"]].filter(Boolean)) {
    const u = new URL(r.url);
    assert.ok(
      u.origin === "https://www.sec.gov" &&
        u.pathname.startsWith("/Archives/edgar/data/") &&
        accession.test(r.accn),
    );
    documents.push({ accn: r.accn, text: excerpts(await request(u.href), specific, 940) });
  }
  const packet = { origin: origins[d.ticker] ?? null, documents };
  s.put(cache, packet);
  return packet;
}
export async function newStatement(ticker, today, asOf, d) {
  if (today === asOf) return false;
  const cik = issuers[ticker];
  if (!cik || ticker !== d.ticker) return true;
  const doc = await request("https://data.sec.gov/submissions/CIK" + cik + ".json", true);
  assert.ok(Number(doc.cik) === Number(cik) && doc.tickers.includes(ticker));
  const rows = doc.filings.recent;
  return rows.form.some(
    (f, i) =>
      ["10-Q", "10-Q/A", "10-K", "10-K/A", "DEF 14A", "8-K", "8-K/A"].includes(f) &&
      rows.filingDate[i] >= asOf &&
      rows.filingDate[i] < today,
  );
}
const operatingSignals = [
  /renewal rates? (?:were|was|of|at|in) [0-9]/gi,
  /(?:retention rate|employee retention).{0,120}\d+\s?%/gi,
  /(?:CET1 capital ratio|net charge-off rate|net interest margin).{0,100}\d+[.\d]*\s?%/gi,
  /(?:cloud revenue|search & other|cloud gross margin|advertising revenues?).{0,120}\d+/gi,
  /(?:liquids production|net production|oil-equivalent production|refining margins).{0,150}\d+/gi,
];
export async function operatingEvidence(s, d) {
  const documents = [];
  for (const r of [d.years.at(-1), d.filings["10-Q"]].filter(Boolean)) {
    const key = "signals-" + r.accn + ".json";
    if (!s.has(key)) {
      const url = new URL(r.url);
      assert.ok(
        url.origin === "https://www.sec.gov" &&
          url.pathname.startsWith("/Archives/edgar/data/") &&
          accession.test(r.accn),
      );
      s.put(key, {
        accn: r.accn,
        url: r.url,
        text: excerpts(await request(url.href), operatingSignals, 340),
      });
    }
    const signals = s.get(key);
    if (signals.text.length) documents.push(signals);
  }
  return documents;
}
