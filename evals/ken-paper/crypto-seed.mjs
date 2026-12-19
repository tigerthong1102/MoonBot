import { z } from "zod";
import { capitalUSD, company, storage, top, prices, variants, symbol } from "./company.mjs";
import { pathToFileURL } from "node:url";
const line = z.string().min(1).max(900);
const role = z.strictObject({ role: line, job: line, model: z.enum(Object.keys(prices)) });
const pct = z.number().positive().max(100);
export const feeds = {
  status: "https://status.coinbase.com/history.rss",
  Fed: "https://www.federalreserve.gov/feeds/press_all.xml",
  SEC: "https://www.sec.gov/news/pressreleases.rss",
  CoinDesk: "https://www.coindesk.com/arc/outboundfeeds/rss/",
  Cointelegraph: "https://cointelegraph.com/rss",
};
export async function setup(s, generate) {
  if (s.has("seed.json") || s.has("journal.json")) throw Error("Already initialized");
  const tickers = s
    .get("catalog.json")
    .filter(
      (v) =>
        v.quote_currency === "USD" &&
        v.status === "online" &&
        !v.trading_disabled &&
        !v.cancel_only &&
        !v.view_only,
    )
    .map((v) => v.base_currency)
    .filter((v) => symbol.safeParse(v).success);
  const org = await company("adaptive-council", s, generate).mandate(
    'Ken, independently design an investable six-month USD 50,000 crypto spot paper mandate beginning today. You decide coins, allocation process, cadence, lean departments, two optional independent directors, risk management and news feeds. No trading yet. Cash allowed. Direct Coinbase USD only, BTC separate benchmark, no derivatives or leverage. After all decisions, fresh common L2 book, modeled 40 bp taker fee and 5 bp additional impact. Choose a pragmatic plan using only inputs we can get: timestamped bid/ask, completed daily returns over 1,7,30,60,90 days, 30-day drawdown and volatility, median 20-day USD volume, recent headlines (not verified facts). No assumed on-chain metrics. Choose time in UTC for daily review. Use reviewSessions 1. Max four positions, 20 bp spread guard, unfreeze below 5 percent drawdown. Pick a freeze threshold above 5 percent. You may review now at inception. Two or three lean specialist desks. Set risk thresholds first, with a soft stop suspending increases and hard stop pausing for review. Distinguish capital preservation from costly inactivity. Adapt model to difficulty using available model IDs. Use Vietnamese. Exactly {"style":"...","risk":"...","check":"...","watch":["2-10 distinct ticker IDs"],"desks":[{"role":"...","job":"...","model":"..."}],"board":[two same-shaped seats],"news":["feed ids"],"maxNamePct":number,"minCashPct":number,"freezePct":number,"drawdownPct":number,"reviewSessions":number,"hourUTC":number}. Use percentage points, not fractions, 0<=minimum cash<100 and 0<freeze<drawdown. Fields under 400 characters.',
    {
      tickers,
      feeds: Object.keys(feeds),
      models: Object.keys(prices),
      day: new Date().toISOString().slice(0, 10),
    },
    z
      .strictObject({
        style: line,
        risk: line,
        check: line,
        watch: z.array(symbol).min(2).max(10),
        desks: z.array(role).min(2).max(3),
        board: z.array(role).length(2),
        news: z.array(z.enum(Object.keys(feeds))).nonempty(),
        maxNamePct: pct,
        minCashPct: z.number().min(0).lt(100),
        freezePct: pct,
        drawdownPct: pct,
        reviewSessions: z.literal(1),
        hourUTC: z.number().int().min(0).max(23),
      })
      .refine(
        (v) =>
          v.watch.every((t) => tickers.includes(t)) &&
          new Set(v.watch).size === v.watch.length &&
          !v.watch.includes("BTC") &&
          v.freezePct > 5 &&
          v.freezePct < v.drawdownPct,
      ),
  );
  const companies = {};
  for (const id of variants) {
    const bind = (p) => ({ ...p, model: id.startsWith("strong-") ? top : p.model });
    companies[id] = {
      ...org,
      desks: org.desks.map(bind),
      board: /-(council|both)$/.test(id) ? org.board.map(bind) : [],
    };
  }
  s.put("seed.json", {
    capitalUSD,
    market: "crypto",
    created: new Date().toISOString(),
    start: "2026-12-19",
    end: "2027-06-19",
    companies,
  });
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await setup(storage(process.env.KEN_FUND));
