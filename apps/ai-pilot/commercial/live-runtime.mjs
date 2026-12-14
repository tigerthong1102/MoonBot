import { readFileSync } from "node:fs";
import * as accounts from "./account.mjs";
import { commercialLedger } from "./checkpoint.mjs";
import { consumption } from "./consumption.mjs";
import { inference } from "./inference.mjs";
import { periods, requireState as check } from "./periods.mjs";
import { recurring } from "./recurring.mjs";
import { startWorkers } from "./runtime.mjs";

export async function inspectDelivery(s, ai) {
  // Merchant and destination checks already passed. An AI provider outage
  // must not suppress signed billing notifications or customer cancellations.
  let routes = [], expires = 0;
  try {
    routes = await ai.refreshRoutes();
    expires = Date.now() + 90000;
    check(routes.length, "model_unavailable");
    await s.funding.refresh();
    // A renewal shortfall blocks new orders and upgrades at admission, not previously reserved orders.
    s.funding.requireCoverage("resume");
  } catch {
    s.ledger.tx(() => {
      const control = s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
      check(control.changes === 1, "missing_sales_control");
      s.audit("pause", "checkout", { reason: "provider_preflight" });
    });
  }
  const checkoutPaused = s.get("SELECT paused FROM ai_controls WHERE scope='checkout'")?.paused !== 0;
  return { routes, expires, checkoutPaused };
}

export function liveSettings(env) {
  check(env.PADDLE_ENVIRONMENT === "live" && env.STARTUPBOT_LIVE_ORIGIN && env.AI_CONFIG &&
    env.AI_RECOVERY_DIR && env.AI_AUTHORITY && env.AI_EXPORT && !env.PAYOS_MODE &&
    env.STARTUPBOT_COMMERCIAL_SANDBOX !== "1", "live_configuration");
  const config = JSON.parse(readFileSync(env.AI_CONFIG, "utf8"));
  check(config.environment === "live" && config.origin === env.STARTUPBOT_LIVE_ORIGIN &&
    !config.acceptance && !config.invitedEmails && !config.sandboxPrepaid, "live_configuration");
  for (const origin of [config.origin, config.accounts]) {
    const u = new URL(origin);
    check(u.protocol === "https:" && u.origin === origin && !u.port, "live_origin");
  }
  check(config.accounts !== config.origin, "live_origin");
  const management = env.OPENROUTER_MANAGEMENT_KEY;
  const master = Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY ?? "", "base64");
  check(master.length === 32 && master.toString("base64") === env.STARTUPBOT_AI_ENCRYPTION_KEY &&
    management && config.liveFunding?.workspace && config.liveFunding.workspace === config.workspace &&
    env.PADDLE_API_KEY?.startsWith("pdl_live_apikey_") &&
    env.PADDLE_WEBHOOK_SECRET?.startsWith("pdl_ntfset_") &&
    /^live_[a-zA-Z0-9]+$/.test(config.clientToken), "live_credentials");
  const port = Number(env.AI_COMMERCIAL_PORT ?? 8719);
  check(Number.isInteger(port) && port >= 0 && port <= 65535, "live_port");
  return { config, management, master, port };
}

// Reuse the existing verified account and inference boundaries. A release
// assembled without the Live account or funding module must stay offline.
export async function openLive(env, command, mobile) {
  check(["check-live", "serve-live"].includes(command), "live_command");
  const { config, management, master, port } = liveSettings(env);
  check(typeof accounts.liveAccountServer === "function", "live_account_unavailable");
  if (mobile) {
    check(config.accounts === mobile.accountOrigin && mobile.mobileOrigin &&
      new URL(mobile.mobileOrigin).hostname !== new URL(config.origin).hostname, "mobile_authority");
  }
  const authority = commercialLedger(env, "serve");
  let server, finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    authority.finish();
  };
  try {
    const s = periods(authority.ledger, "live", { followWorkspace: true });
    const ai = inference(s, { ...config, management, master });
    check(s.funding && ai.fundingGuard === s.funding && typeof ai.refreshRoutes === "function",
      "live_funding_required");
    const account = await accounts.liveAccountServer(s, config, env, ai);
    const { payments, owners } = account;
    server = account.server;
    const summary = { environment: "live", revision: s.catalog.read().revision, commercialGo: false };
    if (command === "check-live") {
      const { routes } = await payments.preflight();
      finish();
      return { ...summary, models: routes.length, listening: false };
    }

    const initial = await inspectDelivery(s, ai);
    const { checkoutPaused } = initial;
    let { routes, expires } = initial;
    let checking;
    s.availableModels = () => Date.now() < expires ? routes : [];
    const update = () => {
      checking ??= ai.refreshRoutes().then((list) => {
        routes = list;
        expires = Date.now() + 90000;
      }, () => { routes = []; }).finally(() => { checking = undefined; });
    };
    ai.recurring = recurring(s, ai, { ...config, owners }, master);
    const companion = mobile && consumption(s, ai, owners);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    if (mobile) mobile.commercial = companion;
    const stopWorkers = startWorkers(ai, payments, update);
    let closing;
    const close = () => closing ??= (async () => {
      if (mobile && mobile.commercial === companion) delete mobile.commercial;
      await Promise.all([stopWorkers(), checking, new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()))]);
      finish();
    })();
    return { ...summary, checkoutPaused, listening: true, port: server.address().port, close };
  } catch (error) {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    finish();
    throw error;
  }
}

if (import.meta.main) {
  process.umask(0o077);
  try {
    check(process.argv.length === 3, "live_command");
    const { close, ...summary } = await openLive(process.env, process.argv[2]);
    if (close) {
      const stop = () => close().catch(() => {
        console.error("live_shutdown_incomplete");
        process.exitCode = 1;
      });
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
    }
    console.log(JSON.stringify(summary));
  } catch (error) {
    const allowed = /^(?:live_(?:configuration|credentials|command|origin|port|account_unavailable|funding_required|accounts)|checkpoint_(?:state|unavailable|configuration|generation)|funding_(?:low|unknown|policy)|merchant_[a-z_]+|domain_unapproved|renewal_shortfall|model_unavailable|wrong_environment|EADDRINUSE)$/;
    console.error(allowed.test(error.message) ? error.message : "live_start_failed");
    process.exitCode = 1;
  }
}
