import { readFileSync } from "node:fs";
import { acquireLedger } from "../restore-guard.mjs";
import { periods, requireState } from "./periods.mjs";
import { billing } from "./paddle.mjs";
import { inference } from "./inference.mjs";
import { accountServer } from "./account.mjs";

process.umask(0o077);
const env = process.env;
const command = process.argv[2];
requireState(
  ["init-empty", "serve", "recover-interrupted", "restore-new"].includes(command) &&
    env.PADDLE_ENVIRONMENT === "sandbox",
  "sandbox_only",
);
const authority = acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, command);
try {
  const s = periods(authority.ledger, env.PADDLE_ENVIRONMENT);
  if (command === "serve") {
    const config = JSON.parse(readFileSync(env.AI_CONFIG, "utf8"));
    requireState(
      config.environment === "sandbox" &&
        config.admin &&
        config.owners.every((x) => typeof x === "string" && x) &&
        env.PADDLE_WEBHOOK_SECRET?.startsWith("pdl_ntfset_"),
    );
    const payments = billing(s, {
      ...config,
      apiKey: env.PADDLE_API_KEY,
      webhookSecret: env.PADDLE_WEBHOOK_SECRET,
    });
    const ai = inference(s, {
      ...config,
      management: env.OPENROUTER_MANAGEMENT_KEY,
      master: Buffer.from(env.STARTUPBOT_AI_ENCRYPTION_KEY ?? "", "base64"),
    });
    const server = accountServer(s, config, payments, ai);
    let pending;
    const timer = setInterval(() => {
      pending ??= payments
        .drain()
        .catch(() => console.error("event_processing_failed"))
        .finally(() => {
          pending = null;
        });
    }, 1000);
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      clearInterval(timer);
      server.close(async () => {
        await pending;
        authority.finish();
      });
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    server.listen(Number(env.PORT ?? 8719), "127.0.0.1");
  } else authority.finish();
} catch (error) {
  authority.finish();
  throw error;
}
