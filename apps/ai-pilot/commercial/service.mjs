import { billingEnvironment } from "./billing-provider.mjs";
import { commercialLedger, recoveryCommand } from "./checkpoint.mjs";
import { periods, requireState } from "./periods.mjs";
import { serveCommercial } from "./runtime.mjs";
process.umask(0o077);
const env = process.env;
const command = process.argv[2];
requireState(
  ["init-empty", "serve", "recover-interrupted", "restore-new", "recovery-status", "recover-cold", "approve-recovery"].includes(command) &&
    billingEnvironment(env) === "sandbox",
  "sandbox_only",
);
if (["recovery-status", "recover-cold", "approve-recovery"].includes(command)) {
  console.log(JSON.stringify(recoveryCommand(env, command, ...process.argv.slice(3))));
} else if (command === "serve") {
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
  const authority = commercialLedger(env, command);
  try {
    periods(authority.ledger, billingEnvironment(env), { followWorkspace: true });
  } finally {
    authority.finish();
  }
}
