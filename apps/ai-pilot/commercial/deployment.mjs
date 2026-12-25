import { billingEnvironment, providerFor } from "./billing-provider.mjs";
import { acquireLedger } from "../restore-guard.mjs";
import { configuredPrices, mappedPrice, originalPrices } from "./paddle-base.mjs";
import { catalogReader, commercialUpgrade } from "./offers.mjs";
import { existsSync, readFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { checkMerchant, checkLiveCheckout, checkDollarPrice } from "./paddle-live.mjs";
import { commercialPlans, hasCommercialPlans, plans } from "./catalog.mjs";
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

export async function verifyPayments(config, env, http = fetch, published) {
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
  if (environment === "live") await checkLiveCheckout(api, config);
  await checkDestination(api, config, env.PADDLE_WEBHOOK_SECRET);
  const defaults = hasCommercialPlans(config) ? commercialPlans : plans;
  const mappings = configuredPrices(config);
  const offers = published ?? defaults;
  check(offers.length === defaults.length, "paddle_mapping");
  const prices = new Set();
  for (const p of defaults) {
    const rate = offers.find((item) => item.id === p.id);
    check(rate?.version === p.version && Number.isSafeInteger(rate.amount) && rate.amount > 0, "paddle_mapping");
    const row = mappings.find((item) => item.id === p.id);
    const entry = { product: row.product, price: mappedPrice(row, rate) };
    check(/^pri_[a-z0-9]{26}$/.test(entry.price) && !prices.has(entry.price), "paddle_mapping");
    if (entry.price !== mappedPrice(row, p))
      check(!mappings.some((m) => m.price === entry.price || m.commercialPrice === entry.price), "paddle_mapping");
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
    prices.add(entry.price);
  }
  return { environment, prices: prices.size, notification: "matched", commercialGo: false };
}

export async function withPublishedCatalog(env, args, inspect, config) {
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
    check(get("SELECT environment FROM ai_authority WHERE singleton=1")?.environment === billingEnvironment(env), "wrong_environment");
    if (config && providerFor(config) === "paddle") originalPrices(get, config);
    const { read } = catalogReader(get);
    const { revision, plans: current } = read();
    if (config && (providerFor(config) === "dodo" || hasCommercialPlans(config))) {
      const plans = commercialUpgrade(current, true);
      if (plans) {
        const preview = { read: () => ({ revision, plans }) };
        return { ...(await inspect(preview, get)), revision, pendingCatalogUpgrade: true, commercialGo: false };
      }
    }
    return { ...(await inspect({ read }, get)), revision, commercialGo: false };
  } finally {
    authority.finish();
  }
}

export async function deploymentCheck(args, env, http) {
  const [command, ...rest] = args;
  if (command === "check-merchant" || command === "check-dollar") {
    check(rest.length === 0, "check_only");
    check(env.PADDLE_ENVIRONMENT === "live", "live_only");
    const api = paddleApi("live", env.PADDLE_API_KEY, http);
    const summary = { environment: "live", onboarding: "completed", commercialGo: false };
    if (command === "check-merchant") {
      await checkMerchant(api);
      return summary;
    }
    const config = JSON.parse(readFileSync(env.AI_CONFIG, "utf8"));
    await checkLiveCheckout(api, config);
    await checkDestination(api, config, env.PADDLE_WEBHOOK_SECRET);
    const price = await checkDollarPrice(api, config);
    return { ...summary, price, transactionCreated: false };
  }
  check(command === "check-only", "check_only");
  const config = JSON.parse(readFileSync(env.AI_CONFIG, "utf8"));
  return withPublishedCatalog(env, rest, (catalog) => verifyPayments(config, env, http, catalog?.read().plans), config);
}

if (import.meta.main) {
  try {
    console.log(await deploymentCheck(process.argv.slice(2), process.env));
  } catch (error) {
    const safe = /^(?:merchant_(?:unverified|pending|in_progress|in_review|action_required|failed)|domain_unapproved|checkout_destination|client_token|notification_(?:configuration|review)|acceptance_(?:mapping|product|price)|dollar_unavailable|paddle_[45][0-9]{2}|ledger_required|existing_ledger|live_only|check_only|wrong_environment)$/;
    console.error("Payment configuration unverified", safe.test(error.message) ? error.message : "configuration_or_provider");
    process.exitCode = 1;
  }
}
