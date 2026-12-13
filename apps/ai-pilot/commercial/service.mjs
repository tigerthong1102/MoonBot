import { acquireLedger } from "../restore-guard.mjs";
import { periods, requireState } from "./periods.mjs";
import { serveCommercial } from "./runtime.mjs";
process.umask(0o077);
const env = process.env;
const command = process.argv[2];
requireState(
  ["init-empty", "serve", "recover-interrupted", "restore-new"].includes(command) &&
    env.PADDLE_ENVIRONMENT === "sandbox",
  "sandbox_only",
);
if (command === "serve") {
  const close = serveCommercial(env);
  let stopping = false;
  const stop = () => {
    if (!stopping) {
      stopping = true;
      close();
    }
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} else {
  const authority = acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, command);
  try {
    periods(authority.ledger, env.PADDLE_ENVIRONMENT, { followWorkspace: true });
  } finally {
    authority.finish();
  }
}
