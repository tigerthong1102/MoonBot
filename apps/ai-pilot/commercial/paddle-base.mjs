import { plans } from "./catalog.mjs";
import { requireState as check } from "./periods.mjs";

const valid = (value, prefix) => typeof value === "string" && new RegExp("^" + prefix + "_[a-z0-9]{26}$").test(value);
const hasTable = (get) => get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_paddle_base'");

export function originalPrices(get, config) {
  const saved = hasTable(get);
  const rows = plans.map(({ id }) => {
    const entry = config[id];
    const original = saved ? get("SELECT product,price FROM ai_paddle_base WHERE plan=?", id) : entry;
    check(valid(original?.product, "pro") && valid(original.price, "pri") &&
      entry?.product === original.product && valid(entry.price, "pri"), "paddle_mapping");
    check(!get("SELECT 1 FROM ai_rates WHERE price=?", original.price), "paddle_mapping");
    if (entry.price !== original.price) {
      check(get("SELECT 1 FROM ai_rates WHERE plan=? AND price=?", id, entry.price), "paddle_mapping");
    }
    return { id, product: original.product, price: original.price };
  });
  check(new Set(rows.map((p) => p.price)).size === rows.length &&
    new Set(rows.map((p) => p.product)).size === rows.length, "paddle_mapping");
  return rows;
}

export function billingPrices(s, config) {
  const rows = originalPrices(s.get, config);
  if (!hasTable(s.get) && (s.get("SELECT 1 FROM ai_rates LIMIT 1") ||
      s.get("SELECT 1 FROM ai_contracts c JOIN orders o ON o.id=c.orderId WHERE o.currency='USD' LIMIT 1"))) {
    s.ledger.tx(() => rememberPrices(s, rows));
  }
  return rows;
}

export function rememberPrices(s, rows) {
  check(s.db.isTransaction, "paddle_mapping");
  if (hasTable(s.get)) {
    for (const row of rows)
      check(s.get("SELECT 1 FROM ai_paddle_base WHERE plan=? AND product=? AND price=?",
        row.id, row.product, row.price), "paddle_mapping");
    return;
  }
  s.db.exec("CREATE TABLE ai_paddle_base(plan TEXT PRIMARY KEY,product TEXT NOT NULL UNIQUE,price TEXT NOT NULL UNIQUE)");
  for (const row of rows) s.run("INSERT INTO ai_paddle_base VALUES(?,?,?)", row.id, row.product, row.price);
}
