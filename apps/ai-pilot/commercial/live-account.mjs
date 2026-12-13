import { bindIssuer } from "./consumption.mjs";
import { verifyPayments } from "./deployment.mjs";
import { billing, paddleApi } from "./paddle.mjs";
import { requireState as check } from "./periods.mjs";
import { enabledModels } from "./allowance.mjs";

const identity = (id) => typeof id === "string" && id.trim() === id && id.length > 0;
function audience(s, config) {
  const { admin, liveAccess, owners, invitedEmails } = config;
  check(identity(admin) && !invitedEmails && !config.sandboxPrepaid, "live_accounts");
  const everyone = liveAccess === "verified";
  if (everyone) check(owners === undefined, "live_accounts");
  else check(liveAccess === "listed" && Array.isArray(owners) && owners.length &&
    owners.every((id) => identity(id) && id !== admin) && new Set(owners).size === owners.length, "live_accounts");
  // The issuer verifies email and ownership on each request. Existing customers
  // must still be able to access their contracts if registration is restricted.
  return {
    includes(id) {
      return identity(id) && id !== admin && (everyone || owners.includes(id) ||
        !!s.get("SELECT 1 FROM ai_contracts WHERE owner=?", id));
    },
    map(fn) {
      return s.all("SELECT id FROM users WHERE id<>?", admin).map(({ id }) => fn(id));
    },
  };
}

export async function prepareLiveAccount(s, raw, env, ai, http) {
  const config = structuredClone(raw);
  check(s.environment === "live" && config.environment === "live" && env.PADDLE_ENVIRONMENT === "live" &&
    env.STARTUPBOT_LIVE_ORIGIN === config.origin && config.accounts !== config.origin &&
    !env.PAYOS_MODE && !config.acceptance, "live_configuration");
  const owners = audience(s, config);
  const funds = s.funding;
  check(funds && funds === ai.fundingGuard && typeof ai.refreshRoutes === "function" &&
    Number.isSafeInteger(funds.snapshot().renewals), "live_funding_required");
  const credentials = {
    PADDLE_ENVIRONMENT: "live",
    PADDLE_API_KEY: env.PADDLE_API_KEY,
    PADDLE_WEBHOOK_SECRET: env.PADDLE_WEBHOOK_SECRET,
  };
  async function verify() {
    const { revision, plans } = s.catalog.read();
    await verifyPayments(config, credentials, http, plans);
    check(s.catalog.read().revision === revision, "stale_catalog");
    return revision;
  }
  await verify();
  bindIssuer(s, config.accounts);
  const payments = billing(s, { ...config, webhookSecret: credentials.PADDLE_WEBHOOK_SECRET },
    paddleApi("live", credentials.PADDLE_API_KEY, http));

  // Keep currency amounts and provider details on the server. The funding
  // guard recomputes outstanding commitments even when the sample is cached.
  // New recurring sales require a full first period plus one renewal.
  function newOrderLimit() {
    try {
      const snapshot = funds.snapshot();
      if (snapshot.status === "funded" && snapshot.shortfall === 0 &&
          Number.isSafeInteger(snapshot.headroom) && snapshot.headroom > 0)
        return Math.floor(snapshot.headroom / 2);
    } catch {
      // Billing history and cancellation must remain accessible during an outage.
    }
    return 0;
  }
  let sampling, retryAt = 0;
  async function refreshOffers() {
    try {
      if (funds.snapshot().status !== "unknown" || Date.now() < retryAt) return;
      sampling ??= Promise.resolve().then(() => funds.refresh()).catch(() => {
        retryAt = Date.now() + 30000;
      }).finally(() => { sampling = undefined; });
      await sampling;
    } catch {
      // Unknown capacity is handled as zero by newOrderLimit.
    }
  }

  // A startup check is not a permanent authorization to sell. A later payment
  // or provider outage must not prevent cancellation or webhook reconciliation.
  async function preflight(plan, owner, action = "checkout") {
    const revision = await verify();
    const routes = await ai.refreshRoutes();
    const contract = plan && s.contract(owner);
    const pinned = contract && !s.restartable(contract) ? contract.revision : undefined;
    const offers = s.catalog.read(pinned).plans.filter((p) => plan ? p.id === plan : p.available);
    check(offers.length && offers.every((p) => enabledModels(s, p.models, routes).length), "model_unavailable");
    await funds.refresh();
    check(s.catalog.read().revision === revision, "stale_catalog");
    funds.requireCoverage(action);
    if (action === "checkout" && plan && (!contract || s.restartable(contract)))
      check(offers[0].allowance <= newOrderLimit(), "funding_low");
    return { routes, revision };
  }
  function canDeliver(owner) {
    for (const scope of ["checkout", "provision", "inference"]) s.enabled(scope, owner);
  }
  function confirmDelivery(owner, authorize) {
    return async () => {
      const user = await authorize();
      canDeliver(owner);
      return user;
    };
  }
  return {
    config: { ...config, owners },
    payments: {
      ...payments,
      preflight,
      refreshOffers,
      newOrderLimit,
      async checkout(owner, email, plan, authorize, revision) {
        canDeliver(owner);
        const prior = s.contract(owner);
        await preflight(plan, owner, prior?.state === "pending" && prior.url ? "resume" : "checkout");
        return payments.checkout(owner, email, plan, confirmDelivery(owner, authorize), revision);
      },
      async manage(owner, action, plan, authorize, revision) {
        if (action === "change") {
          canDeliver(owner);
          await preflight(plan, owner, "change");
          return payments.manage(owner, action, plan, confirmDelivery(owner, authorize), revision);
        }
        return payments.manage(owner, action, plan, authorize, revision);
      },
    },
  };
}
