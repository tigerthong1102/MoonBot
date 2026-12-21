import { billingEnvironment, dodoConnection, providerFor } from "./billing-provider.mjs";
import { stagingAudience } from "./enrollment.mjs";
import { stagingBudget } from "./provider-operations.mjs";
import { readFileSync } from "node:fs";
import { openRouter, routeSnapshot } from "./inference.mjs";
import { verifyPayments, withPublishedCatalog } from "./deployment.mjs";
import { requireState as check } from "./periods.mjs";

export async function preflight(config, env, http = fetch, catalog, candidates = ids => ids, publish) {
  check(config.environment === "sandbox" && billingEnvironment(env) === "sandbox", "sandbox_only");
  check(
    new URL(config.origin).origin === config.origin &&
      config.origin.startsWith("https://") &&
      new URL(config.accounts).origin === config.accounts &&
      config.accounts.startsWith("https://"),
    "origins",
  );
  stagingAudience(config);
  const hosted = providerFor(config) === "dodo" ? dodoConnection(config, env, http) : null;
  check(
    (hosted || (/^test_[a-zA-Z0-9]+$/.test(config.clientToken) &&
      env.PADDLE_WEBHOOK_SECRET?.startsWith("pdl_ntfset_"))) &&
      Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY ?? "", "base64").length === 32 &&
      env.OPENROUTER_MANAGEMENT_KEY,
    "configuration_incomplete",
  );
  check(
    [config.workspace, config.guardrail].every((v) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v)),
    "workspace_or_policy",
  );
  const snapshot = catalog?.read();
  const { prices } = hosted ? await hosted.verify(snapshot?.plans) :
    await verifyPayments(config, { ...env, PADDLE_ENVIRONMENT: "sandbox" }, http, snapshot?.plans);
  const router = openRouter(http);
  const key = env.OPENROUTER_MANAGEMENT_KEY;
  const inventory = await routeSnapshot(router, config, key, candidates);
  const { routes } = inventory;
  check(routes.length, "model_unavailable");
  const lifetimeLimit = await stagingBudget(router, key, config.workspace);
  const list = await router("keys?workspace_id=" + config.workspace, key);
  check(
    list.data.every(
      (entry) => entry.workspace_id === config.workspace && entry.name.startsWith("startupbot-sandbox-"),
    ),
    "unexpected_staging_key",
  );
  if (snapshot) check(catalog.read().revision === snapshot.revision, "stale_catalog");
  publish?.(inventory);
  return {
    environment: "sandbox",
    lifetimeLimit,
    prices,
    models: routes.length,
    routes,
    visibleKeys: list.data.length,
  };
}
if (import.meta.main) {
  try {
    const config = JSON.parse(readFileSync(process.env.AI_CONFIG, "utf8"));
    const result = await withPublishedCatalog(process.env, process.argv.slice(2), (catalog) =>
      preflight(config, process.env, undefined, catalog), config,
    );
    console.log(result);
  } catch (error) {
    console.error(
      "Staging unavailable",
      /^[a-z_0-9]{3,40}$/.test(error.message) ? error.message : "configuration_or_provider",
    );
    process.exitCode = 1;
  }
}
