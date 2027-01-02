import { billingEnvironment, dodoConnection, providerFor } from "./billing-provider.mjs";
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
  const enrolled = (id) => identity(id) && id !== admin && (everyone || owners.includes(id));
  // Existing customers must retain access to their contracts when registration is restricted.
  return {
    canStartOrder: enrolled,
    includes(id) {
      return enrolled(id) || (identity(id) && id !== admin &&
        !!s.get("SELECT 1 FROM ai_contracts WHERE owner=?", id));
    },
    canCheckout(id) {
      if (enrolled(id)) return true;
      if (!identity(id) || id === admin) return false;
      const prior = s.contract(id);
      return prior?.state === "pending" && !prior.subscription && (!!prior.url || prior.phase === "pending");
    },
    map(fn) {
      return s.all("SELECT id FROM users WHERE id<>?", admin).map(({ id }) => fn(id));
    },
  };
}

export async function prepareLiveAccount(s, raw, env, ai, http) {
  const config = structuredClone(raw);
  check(s.environment === "live" && config.environment === "live" && billingEnvironment(env) === "live" &&
    env.STARTUPBOT_LIVE_ORIGIN === config.origin && config.accounts !== config.origin &&
    !env.PAYOS_MODE && !config.acceptance, "live_configuration");
  const hosted = providerFor(config) === "dodo" ? dodoConnection(config, env, http) : null;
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
    if (hosted) await hosted.verify(plans);
    else await verifyPayments(config, credentials, http, plans);
    check(s.catalog.read().revision === revision, "stale_catalog");
    return revision;
  }
  if (!hosted) await verify();
  bindIssuer(s, config.accounts);
  const payments = hosted ? hosted.billing(s) : billing(s, { ...config, webhookSecret: credentials.PADDLE_WEBHOOK_SECRET },
    paddleApi("live", credentials.PADDLE_API_KEY, http));

  function fundingSnapshot(replacement) {
    try {
      return funds.snapshot(Date.now(), replacement);
    } catch {
      return null;
    }
  }
  function newOrderLimit(replacement) {
    const live = fundingSnapshot(replacement);
    const snapshot = live?.admission ?? live;
    if (snapshot?.status !== "funded" || snapshot.shortfall !== 0 ||
        !Number.isSafeInteger(snapshot.headroom) || snapshot.headroom <= 0) return 0;
    const periodsIncludingRenewal = 2;
    return Math.floor(snapshot.headroom / periodsIncludingRenewal);
  }
  let sampling, retryAt = 0;
  async function refreshOffers() {
    if (fundingSnapshot()?.status !== "unknown" || Date.now() < retryAt) return;
    sampling ??= Promise.resolve().then(() => funds.refresh()).catch(() => {
      retryAt = Date.now() + 30000;
    }).finally(() => { sampling = undefined; });
    await sampling;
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
  function downgradePeriod(owner, plan) {
    const grant = s.current(owner);
    if (!grant || grant.frozen || grant.state !== "active" || !grant.renew) return;
    const pinned = s.catalog.read(grant.revision).plans;
    const current = pinned.find((p) => p.id === grant.plan);
    const next = pinned.find((p) => p.id === plan);
    if (next && current && next.amount < current.amount && next.allowance < grant.credits)
      return grant.id;
  }
  function confirmDelivery(owner, authorize, downgrade, plan) {
    return async () => {
      const user = await authorize();
      canDeliver(owner);
      if (downgrade) check(downgradePeriod(owner, plan) === downgrade, "subscription_changed");
      return user;
    };
  }
  return {
    config: { ...config, owners },
    payments: {
      ...payments,
      preflight,
      refreshOffers,
      async resumableUpgrade(owner) {
        // Don't wait on another remote read after the final payment proof.
        // Keep evidence that renewal has stopped even when sales are paused.
        if (s.openingCashMicros) await refreshOffers();
        const proof = await payments.resumableUpgrade(owner);
        if (proof?.request && s.openingCashMicros) funds.requireCoverage("resumeCheckout");
        return proof;
      },
      // Admission for a replacement is computed by newOrderLimit with
      // the exact pending reservation removed. Never dispatch from here.
      async refreshReplacement() {
        const revision = await verify();
        await ai.refreshRoutes();
        await funds.refresh();
        check(s.catalog.read().revision === revision, "stale_catalog");
      },
      newOrderLimit,
      async checkout(owner, email, plan, authorize, revision, promotion) {
        check(owners.canCheckout(owner), "checkout_restricted");
        canDeliver(owner);
        const prior = s.contract(owner);
        const resuming = prior?.state === "pending" && prior.url;
        await preflight(plan, owner, resuming ? "resumeCheckout" : "checkout");
        const confirm = confirmDelivery(owner, authorize);
        return payments.checkout(owner, email, plan, async () => {
          const user = await confirm();
          check(owners.canCheckout(owner), "checkout_restricted");
          if (resuming) funds.requireCoverage("resumeCheckout");
          return user;
        }, revision, promotion);
      },
      async upgradeQuote(owner, plan, authorize, revision, promo) {
        check(hosted, "not_available");
        canDeliver(owner);
        await preflight(plan, owner, "upgrade");
        return payments.upgradeQuote(owner, plan, confirmDelivery(owner, authorize), revision, promo);
      },
      async manage(owner, action, plan, authorize, revision, selection) {
        if (action === "upgrade") {
          check(hosted, "not_available");
          canDeliver(owner);
          await preflight(plan, owner, "upgrade");
          return payments.manage(owner, action, plan, confirmDelivery(owner, authorize), revision, selection);
        }
        if (action === "change") {
          canDeliver(owner);
          const downgrade = downgradePeriod(owner, plan);
          if (downgrade) await verify();
          else await preflight(plan, owner, "change");
          return payments.manage(owner, action, plan, confirmDelivery(owner, authorize, downgrade, plan), revision);
        }
        return payments.manage(owner, action, plan, authorize, revision);
      },
    },
  };
}
