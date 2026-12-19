import { executionLimits } from "./owner-status.mjs";
import { pathToFileURL } from "node:url";
import { capitalUSD, storage } from "./company.mjs";
import assert from "node:assert/strict";

export function candidates(seed, ledger, now, limits) {
  const row = ledger.history.at(-1);
  const us = seed.market === "us";
  assert.ok(us || seed.market === "crypto");
  assert.ok(ledger.capitalUSD === capitalUSD && seed.capitalUSD === capitalUSD);
  if (
    !row ||
    row.closed ||
    row.day < seed.start ||
    row.day > seed.end ||
    now < row.at ||
    now - row.at > 120000
  )
    return [];
  const id = "strong-both",
    account = row.accounts[id];
  const mandate = seed.companies[id];
  if (row.intents[id]?.action !== "target" || account.stopped || account.cash < 0) return [];
  if (
    limits &&
    account.trades.some((t) => t.side === "buy" && (limits.paused || limits.avoid.includes(t.symbol)))
  )
    return [];
  return account.trades
    .filter((t) => !t.refused)
    .map((t, i) => {
      assert.ok(
        mandate.watch.includes(t.symbol) &&
          Number.isFinite(t.qty) &&
          t.qty > 0 &&
          (!us || Number.isInteger(t.qty)),
      );
      assert.ok(Number.isFinite(t.price) && t.price > 0 && ["buy", "sell"].includes(t.side));
      assert.ok(t.at <= now && now - t.at <= (us ? 120000 : 60000));
      const buy = t.side === "buy";
      const step = us && t.price >= 1 ? 100 : 100000000;
      const limit = (buy ? Math.floor(t.price * step) : Math.ceil(t.price * step)) / step;
      assert.ok(limit > 0);
      const prior = ledger.history.at(-2)?.accounts[id];
      const target = row.intents[id].weights[t.symbol] ?? 0;
      if (buy)
        assert.ok(
          target > 0 &&
            target <= mandate.maxNamePct &&
            t.qty * limit <= ((account.nav * target) / 100) * 1.02,
        );
      return {
        client_order_id: ["ken6", seed.market, row.day, t.symbol, i].join("-"),
        symbol: t.symbol + (us ? "" : "/USD"),
        side: t.side,
        type: "limit",
        time_in_force: "ioc",
        qty: us ? String(t.qty) : t.qty.toFixed(8),
        limit_price: limit.toFixed(step === 100 ? 2 : 8),
        priorUnits: prior?.positions[t.symbol] ?? 0,
        expiresAt: t.at + (us ? 120000 : 60000),
      };
    });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const store = storage(process.env.KEN_FUND);
  const ledger = store.has("journal.json") ? store.get("journal.json") : null;
  const row = ledger?.history.at(-1);
  const seed = store.get("seed.json");
  const list =
    row?.intents?.["strong-both"]?.action === "target"
      ? candidates(seed, ledger, Date.now(), executionLimits(store, seed, row.day, row.limits))
      : [];
  console.log(JSON.stringify(list));
}
