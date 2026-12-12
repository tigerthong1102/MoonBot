import { beforeEach, afterEach, expect, it } from "vitest";
import { catalog, Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { opcEntitled, opcReferrals } from "../../apps/ai-pilot/opc-commercial.mjs";

const config = catalog(new URL("../../apps/ai-pilot/catalog.example.json", import.meta.url));
const settings = { opcSandboxCatalogVersion: config.version };
let ledger, db, now;
beforeEach(() => {
  ledger = new Ledger(":memory:");
  db = ledger.db;
  for (const owner of ["buyer", "referrer", "other"]) ledger.issue(owner);
  now = Date.now();
});
afterEach(() => db.close());

function pay(sku = "monthly") {
  const order = ledger.order("buyer", sku, config, "order");
  if (sku !== "topup") ledger.trackSubscription(order, { id: "sub", metadata: { order: order.id }, status: "active" });
  ledger.grant(order, { id: "grant", payment: "payment", start: now, end: now + 10000 });
  return order;
}
const enabled = (when = now) => opcEntitled(db, "buyer", settings, when);
function retire(owner) {
  db.prepare("INSERT INTO account_deletions VALUES (?,?,?,?)").run(owner, "id", "proof", now);
}

it("keeps explicit pilot access independent and denies retired accounts", () => {
  const pilot = { opcOwners: ["buyer", "mobile-only"] };
  expect(opcEntitled(db, "mobile-only", pilot)).toBe(true);
  expect(enabled()).toBe(false);
  expect(opcEntitled(db, "buyer", pilot)).toBe(true);
  expect(opcEntitled(db, "other", pilot)).toBe(false);
  pay();
  retire("buyer");
  expect(opcEntitled(db, "buyer", pilot)).toBe(false);
  expect(enabled()).toBe(false);
});

it.each(["monthly", "annual"])("requires a mapped paid %s period and active subscription", sku => {
  const order = pay(sku);
  expect(enabled(now - 1)).toBe(false);
  expect(enabled()).toBe(true);
  expect(enabled(now + 10000)).toBe(false);
  expect(opcEntitled(db, "other", settings, now)).toBe(false);
  for (const version of ["", " ", undefined, 1, config.version + " "]) {
    expect(opcEntitled(db, "buyer", { opcSandboxCatalogVersion: version }, now)).toBe(false);
  }
  ledger.trackSubscription(order, { id: "sub", metadata: { order: order.id }, status: "canceled" });
  expect(enabled()).toBe(false);
});

it("excludes top-ups even with a bounded grant and forbids attribution after checkout starts", () => {
  const referrals = opcReferrals(ledger, settings);
  const code = referrals.code("referrer");
  pay("topup");
  expect(enabled()).toBe(false);
  expect(() => referrals.attribute("buyer", code)).toThrow("opc_referral_ineligible");
  ledger.order("other", "monthly", config, "pending");
  expect(() => referrals.attribute("other", code)).toThrow("opc_referral_ineligible");
  expect(opcEntitled(db, "other", settings, now)).toBe(false);
});

it("blocks disputed and partially refunded grants without contaminating later renewals", () => {
  const order = pay();
  db.exec("INSERT INTO disputes VALUES ('dispute','payment',100,0)");
  expect(enabled()).toBe(false);
  db.exec("UPDATE disputes SET final=1");
  expect(enabled()).toBe(false);
  db.exec("UPDATE disputes SET held=0");
  expect(enabled()).toBe(true);
  db.exec("INSERT INTO reversals VALUES ('refund','payment',1)");
  expect(enabled()).toBe(false);
  ledger.grant(order, { id: "renewal", payment: "second", start: now + 10000, end: now + 20000 });
  expect(enabled(now + 10000)).toBe(true);
});

it("keeps one stable pre-checkout attribution and purges codes on retirement", () => {
  const referrals = opcReferrals(ledger, settings);
  const code = referrals.code("referrer");
  expect(opcReferrals(ledger, settings).code("referrer")).toBe(code);
  expect(() => referrals.attribute("referrer", code)).toThrow("opc_referral_ineligible");
  expect(() => referrals.attribute("buyer", "invalid")).toThrow("opc_referral_ineligible");
  referrals.attribute("buyer", code);
  expect(() => referrals.attribute("buyer", code)).toThrow("opc_referral_ineligible");
  const other = referrals.code("other");
  expect(() => referrals.attribute("buyer", other)).toThrow("opc_referral_ineligible");
  retire("referrer");
  expect(() => referrals.code("referrer")).toThrow("gateway_access_closed");
  expect(() => referrals.attribute("buyer", other)).toThrow("opc_referral_ineligible");
  expect(() => referrals.attribute("other", code)).toThrow("opc_referral_ineligible");
  pay();
  expect(referrals.estimate("buyer", "grant")).toBeNull();
});

it("never projects commission on top-ups or an unrelated payer", () => {
  const referrals = opcReferrals(ledger, settings);
  referrals.attribute("buyer", referrals.code("referrer"));
  pay("topup");
  expect(referrals.estimate("buyer", "grant")).toBeNull();
  expect(referrals.estimate("other", "grant")).toBeNull();
});

it("reprojects pending amounts from payment-specific retained tax, cumulative refunds and disputes", () => {
  const referrals = opcReferrals(ledger, settings);
  const code = referrals.code("referrer");
  referrals.attribute("buyer", code);
  const { amount, currency } = pay();
  const evidence = { payment: "payment", amount, currency, refunded: 0, retainedTax: 100 };
  const estimate = input => referrals.estimate("buyer", "grant", input);
  for (const input of [undefined, { ...evidence, currency: "eur" }, { ...evidence, payment: "another" },
    { ...evidence, retainedTax: -1 }, { ...evidence, retainedTax: amount + 1 }]) {
    expect(estimate(input)).toMatchObject({ status: "unknown", pendingMinor: null });
  }
  expect(estimate(evidence)).toMatchObject({ code, policy: 1, basisPoints: 1000, status: "pending",
    pendingMinor: Math.floor((amount - 100) / 10) });
  expect(referrals.estimate("other", "grant", evidence)).toBeNull();
  db.exec("INSERT INTO disputes VALUES ('d','payment',50,0)");
  expect(estimate(evidence)).toMatchObject({ status: "withheld", pendingMinor: 0 });
  db.exec("UPDATE disputes SET final=1, held=0");
  expect(estimate(evidence).status).toBe("pending");
  db.exec("INSERT INTO reversals VALUES ('a','payment',50), ('b','payment',125)");
  expect(estimate(evidence).status).toBe("unknown");
  const adjusted = { ...evidence, refunded: 125, retainedTax: 95 };
  expect(estimate(adjusted)).toMatchObject({ refunded: 125, pendingMinor: Math.floor((amount - 220) / 10) });
  db.prepare("INSERT INTO reversals VALUES ('c','payment',?)").run(amount);
  expect(estimate(adjusted)).toMatchObject({ status: "withheld", pendingMinor: 0 });
  retire("buyer");
  expect(estimate(evidence)).toBeNull();
});

it("pins catalog and policy at attribution and rejects invalid configurations", () => {
  expect(() => opcReferrals(ledger, {})).toThrow("opc_referral_disabled");
  expect(() => opcReferrals(ledger, { ...settings, opcReferralPolicy: { version: 1, basisPoints: 100 } }))
    .toThrow("opc_referral_policy");
  const opcReferralPolicy = { version: 2, basisPoints: 750 };
  const referrals = opcReferrals(ledger, { ...settings, opcReferralPolicy });
  expect(() => opcReferrals(ledger, { ...settings, opcReferralPolicy:{version:2,basisPoints:850} }))
    .toThrow("opc_referral_policy");
  referrals.attribute("buyer", referrals.code("referrer"));
  const { amount, currency } = pay();
  const evidence = { payment: "payment", amount, currency, refunded: 0, retainedTax: 0 };
  expect(opcReferrals(ledger, settings).estimate("buyer", "grant", evidence))
    .toMatchObject({ policy: 2, basisPoints: 750, pendingMinor: Math.floor(amount * 0.075) });
  expect(opcReferrals(ledger, { opcSandboxCatalogVersion: "other" }).estimate("buyer", "grant", evidence)).toBeNull();
});

it("rejects invalid monetary rows before projecting pending amounts", () => {
  const referrals = opcReferrals(ledger, settings);
  referrals.attribute("buyer", referrals.code("referrer"));
  const { amount, currency } = pay();
  const evidence = { payment: "payment", amount, currency, refunded: 0, retainedTax: 0 };
  const update = db.prepare("UPDATE orders SET amount=?");
  for (const invalid of [-1, 0, 0.5, 100000000, "invalid"]) {
    update.run(invalid);
    expect(enabled()).toBe(false);
    expect(referrals.estimate("buyer", "grant", { ...evidence, amount: invalid })).toBeNull();
  }
  update.run(amount);
  const refund = db.prepare("INSERT OR REPLACE INTO reversals VALUES ('event','payment',?)");
  for (const invalid of [-1, 0, 0.5, amount + 1, "invalid"]) {
    refund.run(invalid);
    expect(enabled()).toBe(false);
    expect(referrals.estimate("buyer", "grant", { ...evidence, refunded: invalid })).toBeNull();
  }
});
