import { commercialPlans } from "./catalog.mjs";
import { createDodoApi } from "./dodo-api.mjs";
import { dodoBilling, dodoCatalog, verifyDodoOffer } from "./dodo.mjs";
import { requireState as check } from "./periods.mjs";

export function billingEnvironment(env) {
  const { AI_BILLING_ENVIRONMENT: mode, PADDLE_ENVIRONMENT: legacy } = env;
  check(!mode || !legacy || mode === legacy, "wrong_environment");
  return mode ?? legacy;
}

export function providerFor(config) {
  const provider = config.billingProvider ?? "paddle";
  check(["paddle", "dodo"].includes(provider) && (provider === "dodo" || !config.dodo), "billing_provider");
  return provider;
}

export const dodoEvents = [
  "payment.succeeded", "refund.succeeded",
  "dispute.opened", "dispute.expired", "dispute.accepted", "dispute.cancelled",
  "dispute.challenged", "dispute.won", "dispute.lost", "subscription.updated",
  "subscription.cancelled", "subscription.expired", "subscription.on_hold", "subscription.failed",
  "subscription.active", "subscription.renewed", "subscription.plan_changed",
  "subscription.paused", "subscription.unpaused", "subscription.past_due",
];

export function dodoConnection(config, env, http) {
  dodoCatalog(config);
  const live = config.environment === "live";
  check(config.environment === billingEnvironment(env) && !env.PAYOS_MODE &&
    !env.PADDLE_API_KEY && !env.PADDLE_WEBHOOK_SECRET && !config.clientToken, "dodo_config");
  check(!live || env.STARTUPBOT_DODO_LIVE_BUSINESS === config.dodo.businessId, "merchant_unapproved");
  const api = createDodoApi({
    environment: config.environment, businessId: config.dodo.businessId, fetchImpl: http,
    apiKey: live ? env.DODO_LIVE_API_KEY : env.DODO_TEST_API_KEY,
    webhookSecret: live ? env.DODO_LIVE_WEBHOOK_SECRET : env.DODO_TEST_WEBHOOK_SECRET,
  });
  return {
    billing: (s) => dodoBilling(s, config, api),
    async verify(plans = commercialPlans) {
      check(plans.length === commercialPlans.length, "dodo_config");
      await api.verifyWebhook({ id: config.dodo.webhookId, url: config.origin + "/webhooks/dodo", events: dodoEvents });
      for (const plan of plans) await verifyDodoOffer(api, config, plan);
      return { prices: plans.length };
    },
  };
}
