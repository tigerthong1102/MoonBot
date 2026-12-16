import { commercialPlans, hasCommercialPlans, plans } from "./catalog.mjs";
import { requireState as check } from "./periods.mjs";

const valid = (value, prefix) => typeof value === "string" && new RegExp("^" + prefix + "_[a-z0-9]{26}$").test(value);
const classic = (id) => plans.some((p) => p.id === id);
const hasTable = (get) => get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_paddle_base'");
const extended = (get) => get("SELECT 1 FROM pragma_table_info('ai_paddle_base') WHERE name='commercialPrice'");

export function configuredPrices(config, error = "paddle_mapping") {
  const commercial = hasCommercialPlans(config);
  const prices = new Set(), products = new Set();
  return (commercial ? commercialPlans : plans).map(({ id }) => {
    const { product, price, commercialPrice } = config[id] ?? {};
    check(valid(product, "pro") && !products.has(product) &&
      (commercialPrice === undefined || (commercial && classic(id))), error);
    products.add(product);
    for (const value of commercialPrice === undefined ? [price] : [price, commercialPrice]) {
      check(valid(value, "pri") && !prices.has(value), error);
      prices.add(value);
    }
    return { id, product, price, commercialPrice: commercialPrice ?? null };
  });
}

export function mappedPrice(row, plan) {
  check(row && row.id === plan.id, "paddle_mapping");
  return plan.price ?? (plan.version === "ai-v2" ? row.commercialPrice ?? row.price : row.price);
}

export function originalPrices(get, config) {
  const saved = hasTable(get);
  const six = hasCommercialPlans(config);
  const upgraded = extended(get);
  check(!upgraded || six, "paddle_mapping");
  const legacy = six && ((saved && !upgraded) ||
    get("SELECT 1 FROM orders WHERE currency='USD' AND version='ai-v1' LIMIT 1"));
  const rows = configuredPrices(config).map((entry) => {
    const { id, product } = entry;
    if (legacy && classic(id)) check(entry.commercialPrice, "paddle_mapping");
    const previous = saved && get("SELECT * FROM ai_paddle_base WHERE plan=?", id);
    if (saved && (upgraded || classic(id))) check(previous?.product === product, "paddle_mapping");
    if (upgraded) check(!!previous.commercialPrice === !!entry.commercialPrice, "paddle_mapping");
    function original(field, version) {
      const value = previous?.[field] ?? entry[field];
      if (!value) return null;
      check(valid(value, "pri") && !get("SELECT 1 FROM ai_rates WHERE price=?", value), "paddle_mapping");
      if (entry[field] !== value) {
        check(get(`SELECT 1 FROM ai_rates r JOIN ai_catalog c ON c.revision=r.revision
          WHERE r.plan=? AND r.price=? AND json_extract(c.terms,'$[0].version')=?`,
          id, entry[field], version), "paddle_mapping");
      }
      return value;
    }
    const price = original("price", six && !entry.commercialPrice ? "ai-v2" : "ai-v1");
    return { id, product, price, commercialPrice: original("commercialPrice", "ai-v2") };
  });
  const prices = rows.flatMap((p) => p.commercialPrice ? [p.price, p.commercialPrice] : [p.price]);
  check(new Set(prices).size === prices.length, "paddle_mapping");
  return rows;
}

export function billingPrices(s, config) {
  const rows = originalPrices(s.get, config);
  check(s.catalog.read().plans.length === rows.length, "paddle_mapping");
  const migrate = hasTable(s.get)
    ? rows.length > plans.length && !extended(s.get)
    : s.get("SELECT 1 FROM ai_rates LIMIT 1") ||
      s.get("SELECT 1 FROM ai_contracts c JOIN orders o ON o.id=c.orderId WHERE o.currency='USD' LIMIT 1");
  if (migrate) s.ledger.tx(() => rememberPrices(s, rows));
  return rows;
}

export function rememberPrices(s, rows) {
  check(s.db.isTransaction, "paddle_mapping");
  const six = rows.length > plans.length;
  const saved = hasTable(s.get);
  const migrate = six && !extended(s.get);
  if (!saved)
    s.db.exec("CREATE TABLE ai_paddle_base(plan TEXT PRIMARY KEY,product TEXT NOT NULL UNIQUE,price TEXT NOT NULL UNIQUE)");
  if (migrate) s.db.exec("ALTER TABLE ai_paddle_base ADD COLUMN commercialPrice TEXT");
  check(six === !!extended(s.get), "paddle_mapping");
  for (const { id, product, price, commercialPrice } of rows) {
    if (!saved || (migrate && !classic(id)))
      s.run("INSERT INTO ai_paddle_base(plan,product,price) VALUES(?,?,?)", id, product, price);
    if (migrate && commercialPrice)
      s.run("UPDATE ai_paddle_base SET commercialPrice=? WHERE plan=?", commercialPrice, id);
    const row = s.get("SELECT * FROM ai_paddle_base WHERE plan=?", id);
    check(row?.product === product && row.price === price && (row.commercialPrice ?? null) === commercialPrice, "paddle_mapping");
  }
}
