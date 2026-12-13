import { stagingBudget } from "./provider-operations.mjs";
import { readFileSync } from "node:fs";
import { models, openRouter } from "./inference.mjs";
import { billing, paddleApi } from "./paddle.mjs";
import { sandboxCatalog } from "./sandbox-catalog.mjs";
import { requireState as check } from "./periods.mjs";

export async function preflight(config, env, http = fetch) {
  check(config.environment === "sandbox" && env.PADDLE_ENVIRONMENT === "sandbox", "sandbox_only");
  check(
    new URL(config.origin).origin === config.origin &&
      config.origin.startsWith("https://") &&
      new URL(config.accounts).origin === config.accounts &&
      config.accounts.startsWith("https://"),
    "origins",
  );
  check(
    config.admin &&
      Array.isArray(config.owners) &&
      config.owners.length === 3 &&
      new Set(config.owners).size === 3 &&
      config.owners.every((x) => typeof x === "string" && x.length > 0),
    "identities",
  );
  check(
    /^test_[a-zA-Z0-9]+$/.test(config.clientToken) &&
      env.PADDLE_WEBHOOK_SECRET?.startsWith("pdl_ntfset_") &&
      Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY ?? "", "base64").length === 32 &&
      env.OPENROUTER_MANAGEMENT_KEY,
    "configuration_incomplete",
  );
  check(
    [config.workspace, config.guardrail].every((v) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v)),
    "workspace_or_policy",
  );
  const paddle = paddleApi("sandbox", env.PADDLE_API_KEY, http);
  billing({ environment: "sandbox" }, config, paddle);
  const catalog = await sandboxCatalog(paddle);
  for (const name of ["plus", "super", "ultra"])
    check(
      catalog[name].product === config[name].product && catalog[name].price === config[name].price,
      "paddle_mapping",
    );
  const router = openRouter(http);
  const key = env.OPENROUTER_MANAGEMENT_KEY;
  const { data } = await router(
    "guardrails/policies/model-availability/" + config.guardrail + "?workspace_id=" + config.workspace,
    key,
  );
  check(
    data.id === config.guardrail &&
      data.policy_type === "model_availability" &&
      data.config.allowed_providers?.length === 1 &&
      data.config.allowed_providers[0] === "openai" &&
      data.config.allowed_models?.length === models.length &&
      models.every((m) => data.config.allowed_models.includes(m + "-2025-04-14")),
    "policy_review",
  );
  const lifetimeLimit = await stagingBudget(router, key, config.workspace);
  const list = await router("keys?workspace_id=" + config.workspace, key);
  check(
    list.data.every(
      (entry) => entry.workspace_id === config.workspace && entry.name.startsWith("startupbot-sandbox-"),
    ),
    "unexpected_staging_key",
  );
  return {
    environment: "sandbox",
    lifetimeLimit,
    prices: 3,
    models: models.length,
    visibleKeys: list.data.length,
  };
}
if (import.meta.main) {
  try {
    const config = JSON.parse(readFileSync(process.env.AI_CONFIG, "utf8"));
    console.log(await preflight(config, process.env));
  } catch (error) {
    console.error(
      "Staging unavailable",
      /^[a-z_0-9]{3,40}$/.test(error.message) ? error.message : "configuration_or_provider",
    );
    process.exitCode = 1;
  }
}
