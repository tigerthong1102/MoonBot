import { waves } from "./waves.mjs";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { feeds } from "./crypto-seed.mjs";
import { symbol } from "./company.mjs";

const dayMs = 86400000;
const DAY = (t) => new Date(t).toISOString().slice(0, 10);
async function read(url, json = true) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(12000) });
  assert.ok(res.ok, "No fresh market response: " + res.status);
  return json ? res.json() : res.text();
}
async function product(ticker, path) {
  return read("https://api.exchange.coinbase.com/products/" + symbol.parse(ticker) + "-USD/" + path);
}

export function metrics(raw, now) {
  const midnight = Math.floor(now / dayMs) * 86400;
  const rows = raw
    .filter((a) => a[0] < midnight)
    .sort((a, b) => b[0] - a[0])
    .slice(0, 181);
  assert.equal(rows.length, 181);
  assert.ok(
    rows.every(
      (a, i) =>
        a[0] === midnight - (i + 1) * 86400 &&
        a.slice(1, 6).every(Number.isFinite) &&
        a[4] > 0 &&
        a[5] >= 0 &&
        Number.isFinite(a[4] * a[5]),
    ),
  );
  const px = rows[0][4],
    returns = {};
  for (const d of [1, 7, 30, 60, 90, 126, 180]) returns[d] = 100 * (px / rows[d][4] - 1);
  const daily = rows.slice(0, 30).map((r, i) => 100 * (r[4] / rows[i + 1][4] - 1));
  const mean = daily.reduce((a, b) => a + b, 0) / 30;
  const volatility = Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / 29);
  let peak = 0,
    drawdown = 0;
  for (const r of rows.slice(0, 31).reverse()) {
    peak = Math.max(peak, r[4]);
    drawdown = Math.max(drawdown, 100 * (1 - r[4] / peak));
  }
  const volumes = rows
    .slice(0, 20)
    .map((r) => r[5] * r[4])
    .sort((a, b) => a - b);
  return {
    waves: waves(rows.map(([, l, h, , c, v]) => ({ l, h, c, v }))),
    last: DAY(rows[0][0] * 1000),
    px,
    returns,
    volatility,
    drawdown,
    medianUSD: (volumes[9] + volumes[10]) / 2,
  };
}

async function news(id) {
  try {
    const body = await read(feeds[id], false);
    const entries = body.split(/<item(?:\s[^>]*)?>/i).slice(1);
    assert.ok(entries.length);
    const items = [];
    for (const entry of entries) {
      const field = (k) =>
        entry
          .match(new RegExp("<" + k + ">([\\s\\S]*?)</" + k + ">", "i"))?.[1]
          ?.replace(/<!\[CDATA\[|\]\]>/g, "")
          .trim();
      const at = Date.parse(field("pubDate")),
        title = field("title"),
        url = field("link");
      if (
        !title ||
        !Number.isFinite(at) ||
        at > Date.now() ||
        Date.now() - at > dayMs ||
        !url?.startsWith("https://")
      )
        continue;
      items.push({ at, title: title.replace(/<[^>]*>/g, "").slice(0, 180), url });
    }
    return { id, items: items.slice(0, 5) };
  } catch {
    return { id, unavailable: true, items: [] };
  }
}

export async function depth(tickers) {
  const quotes = {};
  for (const id of tickers) {
    const raw = await product(id, "book?level=2");
    const levels = (side) => {
      let value = 0;
      const used = [];
      for (const [p, q] of side) {
        const price = Number(p),
          units = Number(q);
        assert.ok(price > 0 && units > 0 && Number.isFinite(price * units));
        value += price * units;
        used.push([price, units]);
        if (value >= 75000 || used.length >= 2000) break;
      }
      return used;
    };
    const bids = levels(raw.bids),
      asks = levels(raw.asks);
    quotes[id] = { at: Date.parse(raw.time), bid: bids[0][0], ask: asks[0][0], bids, asks };
    await sleep(130);
  }
  return quotes;
}
export function screen(measures, q) {
  const spreadBps = 10000 * (q.ask / q.bid - 1);
  const eligible =
    q.bid > 0 &&
    q.ask >= q.bid &&
    !!measures &&
    measures.returns[30] > 0 &&
    measures.returns[60] > 0 &&
    measures.volatility > 0 &&
    measures.drawdown <= 25 &&
    measures.medianUSD >= 20000000 &&
    spreadBps <= 20;
  return {
    ...measures,
    spreadBps,
    eligible,
    score: eligible ? measures.returns[60] / measures.volatility : null,
  };
}

export async function research(org) {
  const symbols = [...new Set([...org.watch, "BTC"])];
  const sources = await Promise.all(org.news.map(news));
  const now = Date.now(),
    history = {},
    skipped = [];
  for (const id of symbols) {
    try {
      history[id] = metrics(await product(id, "candles?granularity=86400"), now);
    } catch {
      skipped.push(id);
    }
    await sleep(160);
  }
  const quotes = await depth(symbols),
    facts = {};
  for (const id of symbols) {
    const { at, bid, ask } = quotes[id];
    assert.ok(Date.now() - at <= 60000 && at <= Date.now() && ask >= bid);
    facts[id] = { at, bid, ask, ...screen(history[id], quotes[id]) };
  }
  assert.ok(!skipped.length, "Incomplete market history");
  facts.BTC.eligible = false;
  return {
    day: DAY(now),
    at: Date.now(),
    venue: "Coinbase Exchange USD",
    benchmark: "BTC",
    facts,
    skipped,
    sources,
    rule: "BTC benchmark only. Swing details from closed daily bars. 20-day support/resistance excludes current bar. ATR is simple 14-bar mean true range as % close. Volume ratio vs prior 20. Use 126 and 180 days for longer horizon vs BTC, not an earnings forecast. Returns, drawdown and sample volatility in percent, daily UTC candles. Median USD estimated by close times volume. Fee 40 bp + impact 5 bp each side. No purchase of ineligible assets. If no eligible assets, hold cash. Headlines unverified. News unavailable does not imply no events.",
  };
}
