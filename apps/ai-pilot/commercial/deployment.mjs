import { acquireLedger } from "../restore-guard.mjs";
import { catalogReader } from "./offers.mjs";
import { existsSync, readFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { plans } from "./catalog.mjs";
import { paddleApi, validatePrice } from "./paddle.mjs";
import { requireState as check } from "./periods.mjs";

const required = [
  "transaction.completed",
  "transaction.payment_failed",
  "transaction.past_due",
  "transaction.updated",
  "subscription.created",
  "subscription.updated",
  "subscription.past_due",
  "subscription.activated",
  "subscription.paused",
  "subscription.resumed",
  "subscription.canceled",
  "adjustment.created",
  "adjustment.updated",
];
const hash = (value) => createHash("sha256").update(value).digest();

export async function checkDestination(api, config, secret) {
  check(
    /^ntfset_[a-z0-9]{26}$/.test(config.notification) &&
      typeof secret === "string" &&
      /^pdl_ntfset_[a-zA-Z0-9]{26}_[a-zA-Z0-9+/]{32}$/.test(secret),
    "notification_configuration",
  );
  const notification = await api("/notification-settings/" + config.notification);
  check(
    notification.id === config.notification &&
      notification.active === true &&
      notification.type === "url" &&
      notification.api_version === 1 &&
      notification.traffic_source === "platform" &&
      notification.include_sensitive_fields === false &&
      notification.destination === config.origin + "/webhooks/paddle" &&
      required.every((name) => notification.subscribed_events?.some((e) => e.name === name)) &&
      typeof notification.endpoint_secret_key === "string" &&
      timingSafeEqual(hash(secret), hash(notification.endpoint_secret_key)),
    "notification_review",
  );
}

export async function verifyPayments(config, env, http = fetch, published = plans) {
  const environment = env.PADDLE_ENVIRONMENT;
  check(config.environment === environment && ["sandbox", "live"].includes(environment), "environment");
  for (const origin of [config.origin, config.accounts]) {
    check(
      typeof origin === "string" && origin.startsWith("https://") && new URL(origin).origin === origin,
      "origin",
    );
  }
  check(
    typeof config.clientToken === "string" &&
      (environment === "sandbox" ? /^test_[a-zA-Z0-9]+$/ : /^live_[a-zA-Z0-9]+$/).test(config.clientToken),
    "client_token",
  );
  const api = paddleApi(environment, env.PADDLE_API_KEY, http);
  await checkDestination(api, config, env.PADDLE_WEBHOOK_SECRET);
  const products = new Set(),
    prices = new Set();
  for (const p of plans) {
    const rate = published.find((item) => item.id === p.id);
    check(rate && Number.isSafeInteger(rate.amount) && rate.amount > 0, "paddle_mapping");
    const entry = { ...config[p.id], price: rate.price ?? config[p.id]?.price };
    check(
      /^pro_[a-z0-9]{26}$/.test(entry?.product) &&
        /^pri_[a-z0-9]{26}$/.test(entry.price) &&
        !products.has(entry.product) &&
        !prices.has(entry.price),
      "paddle_mapping",
    );
    const product = await api("/products/" + entry.product);
    check(
      product.id === entry.product &&
        product.status === "active" &&
        product.name === p.name &&
        product.custom_data?.startupbot === p.id &&
        product.tax_category === "saas",
      "product_review",
    );
    const price = await api("/prices/" + entry.price);
    check(price.id === entry.price, "price_review");
    validatePrice(price, rate, entry.product);
    products.add(entry.product);
    prices.add(entry.price);
  }
  return { environment, prices: prices.size, notification: "matched", commercialGo: false };
}

export async function withPublishedCatalog(env, args, inspect) {
  const initial = args.length === 1 && args[0] === "initial";
  check(!args.length || initial, "check_only");
  const { AI_AUTHORITY: directory, AI_EXPORT: file } = env;
  if (initial) {
    check(!(directory && existsSync(directory)) && !(file && existsSync(file)), "existing_ledger");
    return { ...(await inspect()), revision: null, commercialGo: false };
  }
  check(directory && file, "ledger_required");
  const authority = acquireLedger(file, directory, "inspect");
  try {
    const get = (sql, ...values) => authority.db.prepare(sql).get(...values);
    check(get("SELECT environment FROM ai_authority WHERE singleton=1")?.environment === env.PADDLE_ENVIRONMENT, "wrong_environment");
    const { read } = catalogReader(get);
    const { revision } = read();
    return { ...(await inspect({ read }, get)), revision, commercialGo: false };
  } finally {
    authority.finish();
  }
}

if (import.meta.main) {
  try {
    check(process.argv[2] === "check-only", "check_only");
    const config = JSON.parse(readFileSync(process.env.AI_CONFIG, "utf8"));
    const result = await withPublishedCatalog(process.env, process.argv.slice(3), (catalog) =>
      verifyPayments(config, process.env, undefined, catalog?.read().plans),
    );
    console.log(result);
  } catch {
    console.error("Payment configuration unverified. Check the stopped ledger, environment, credentials, notification and catalog.");
    process.exitCode = 1;
  }
}
