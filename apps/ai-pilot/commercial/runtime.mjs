import { billingEnvironment, dodoConnection, providerFor } from "./billing-provider.mjs";
import { hasCommercialPlans } from "./catalog.mjs";
import { configuredPrices, originalPrices } from "./paddle-base.mjs";
import { SandboxInvitations, stagingAudience } from "./enrollment.mjs";
import { payosApi } from "./payos-api.mjs";
import { recurring } from "./recurring.mjs";
import { enabledModels } from "./allowance.mjs";
import { preflight } from "./check-staging.mjs";
import { readFileSync } from "node:fs";
import { commercialLedger } from "./checkpoint.mjs";
import { periods, requireState } from "./periods.mjs";
import { billing } from "./paddle.mjs";
import { inference } from "./inference.mjs";
import { accountServer } from "./account.mjs";

import { consumption, bindIssuer } from "./consumption.mjs";
// The staging process can verify callbacks but may never offer live payOS links.
export function payosVerifier(env) {
  if (!env.PAYOS_MODE) return;
  requireState(env.PAYOS_MODE === "verify-only", "payos_mode");
  const { get, verifyWebhook } = payosApi({
    clientId: env.PAYOS_CLIENT_ID,
    apiKey: env.PAYOS_API_KEY,
    checksumKey: env.PAYOS_CHECKSUM_KEY,
  });
  return { api: { get, verifyWebhook } };
}
export function configuredPeriods(ledger, config) {
  const hosted = providerFor(config) === "dodo";
  const commercial = hosted || hasCommercialPlans(config);
  const db = ledger.db;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_merchant'").get())
    requireState(hosted && db.prepare("SELECT 1 FROM hosted_merchant WHERE provider=? AND merchant=?")
      .get("dodo", config.dodo?.businessId ?? null), "wrong_merchant");
  if (commercial && !hosted) {
    const get = (sql, ...params) => ledger.db.prepare(sql).get(...params);
    if (get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_rates'")) originalPrices(get, config);
    else configuredPrices(config);
  }
  return periods(ledger, config.environment, { followWorkspace: true, commercial });
}

// Keep the account's quoted total and request identity intact across the
// staging preflight. Status, Keep and cancellation must remain read-accessible.
export function stagingPlanChanges(payments, verify) {
  return {
    async upgradeQuote(owner, plan, authorize, revision, promo) {
      await verify(plan, owner);
      return payments.upgradeQuote(owner, plan, authorize, revision, promo);
    },
    async manage(owner, action, plan, authorize, revision, selection) {
      if (action === "change" || action === "upgrade") await verify(plan, owner);
      return payments.manage(owner, action, plan, authorize, revision, selection);
    },
  };
}

export function serveCommercial(env, mobile) {
  requireState(billingEnvironment(env) === "sandbox", "sandbox_only");
  const authority = commercialLedger(env, "serve");
  try {
    const raw = JSON.parse(readFileSync(env.AI_CONFIG, "utf8"));
    const hosted = providerFor(raw) === "dodo" ? dodoConnection(raw, env) : null;
    requireState(raw.environment === "sandbox" && (hosted || env.PADDLE_WEBHOOK_SECRET?.startsWith("pdl_ntfset_")));
    stagingAudience(raw);
    const s = configuredPeriods(authority.ledger, raw);
    bindIssuer(s, raw.accounts);
    const { invitedEmails, ...config } = raw;
    if (invitedEmails) config.owners = new SandboxInvitations(s, raw);
    const payments = hosted ? hosted.billing(s) : billing(s, {
      ...config,
      apiKey: env.PADDLE_API_KEY,
      webhookSecret: env.PADDLE_WEBHOOK_SECRET,
    });
    const ai = inference(s, {
      ...config,
      management: env.OPENROUTER_MANAGEMENT_KEY,
      master: Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY ?? "", "base64"),
    });
    s.funding = ai.fundingGuard;
    ai.recurring = recurring(s, ai, config, Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY, "base64"));
    let routes = [],
      expires = 0;
    s.availableModels = () => (Date.now() < expires ? routes : []);
    const remember = (list) => {
      routes = list;
      expires = Date.now() + 90000;
    };
    let checking;
    const update = () => {
      checking ??= ai.refreshRoutes(remember)
        .catch(() => remember([]))
        .finally(() => {
          checking = undefined;
        });
    };
    const verify = async (plan, owner) => {
      const result = await preflight(raw, env, undefined, s.catalog, ids => {
        const contract = plan && s.contract(owner);
        const revision = contract && !s.restartable(contract) ? contract.revision : undefined;
        const offer = s.catalog.read(revision).plans.find(p => p.id === plan);
        return enabledModels(s, plan ? offer?.models ?? [] : ids, ids);
      }, snapshot => ai.installRoutes(snapshot, remember));
      if (plan) {
        const contract = s.contract(owner);
        const pinned = contract && !s.restartable(contract) ? contract.revision : undefined;
        const offer = s.catalog.read(pinned).plans.find((p) => p.id === plan);
        requireState(
          offer && enabledModels(s, offer.models, result.routes).length,
          "model_unavailable",
        );
      }
      await s.funding.refresh();
      s.funding.requireCoverage("checkout");
      return result;
    };
    const server = accountServer(
      s,
      config,
      {
        ...payments,
        payos: payosVerifier(env),
        preflight: verify,
        ...stagingPlanChanges(payments, verify),
        async checkout(owner, email, plan, authorize, revision, promotion) {
          s.enabled("checkout", owner);
          await verify(plan, owner);
          const funded = async () => {
            await s.funding.refresh();
            await authorize();
            s.funding.requireCoverage("checkout");
          };
          return payments.checkout(owner, email, plan, funded, revision, promotion);
        },
      },
      ai,
    );
    if (mobile) {
      requireState(
        config.accounts === mobile.accountOrigin &&
          mobile.mobileOrigin &&
          new URL(mobile.mobileOrigin).hostname !== new URL(config.origin).hostname,
        "mobile_authority",
      );
      mobile.commercial = consumption(s, ai, config.owners);
    }
    const stopWorkers = startWorkers(ai, payments, update, hosted ? ai.activate : undefined);
    server.listen(Number(env.AI_COMMERCIAL_PORT ?? (mobile ? 8719 : (env.PORT ?? 8719))), "127.0.0.1");
    let drained = false;
    process.once("beforeExit", (code) => {
      if (code === 0 && drained) authority.finish();
    });
    return () => {
      const finished = stopWorkers();
      server.close(async (error) => {
        await Promise.all([finished, checking]);
        drained = !error;
      });
    };
  } catch (error) {
    authority.finish();
    throw error;
  }
}

export function startWorkers(ai, payments, update, activate) {
  update();
  const refreshRoutes = setInterval(update, 60000);
  let pending, settlement, routine, activation, revocation;
  const revoke = payments.revokeClosedKeys && setInterval(() => {
    revocation ??= payments.revokeClosedKeys(ai.disable)
      .catch(() => console.error("period_key_disable_pending"))
      .finally(() => { revocation = undefined; });
  }, 15000);
  const targeted = new Map();
  let requested = 0, stopping = false;
  function drain() {
    if (pending || stopping) return;
    if (requested) requested--;
    pending = payments.drain()
      .catch(() => console.error("event_processing_failed"))
      .finally(() => {
        pending = undefined;
        if (requested) drain();
      });
  }
  const unwatch = activate && payments.watchPayments?.({
    queued() {
      requested++;
      drain();
    },
    active(grantId) {
      if (targeted.has(grantId)) return;
      const task = Promise.resolve().then(() => activate(grantId))
        .catch(() => console.error("period_key_pending_review"))
        .finally(() => targeted.delete(grantId));
      targeted.set(grantId, task);
    },
  });
  const keys = activate && setInterval(() => {
    activation ??= activate()
      .catch(() => console.error("period_key_pending_review"))
      .finally(() => { activation = undefined; });
  }, 5000);
  const schedule = setInterval(() => {
    try {
      ai.work.prune?.();
    } catch {
      console.error("work_cleanup_failed");
    }
    routine ??= ai.recurring
      .tick()
      .catch(() => console.error("routine_paused"))
      .finally(() => {
        routine = undefined;
      });
  }, 15000);
  const timer = setInterval(() => {
    settlement ??= ai
      .drain()
      .catch(() => console.error("settlement_failed"))
      .finally(() => {
        settlement = null;
      });
    drain();
  }, 1000);
  return async () => {
    stopping = true;
    clearInterval(timer);
    clearInterval(schedule);
    clearInterval(refreshRoutes);
    clearInterval(revoke);
    clearInterval(keys);
    await pending;
    unwatch?.();
    await Promise.all([settlement, routine, activation, revocation, ...targeted.values()]);
    await payments.revokeClosedKeys?.(ai.disable);
  };
}
