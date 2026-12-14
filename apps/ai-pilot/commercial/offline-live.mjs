// One-shot maintenance only. No HTTP listener, credentials or provider calls.
import { commercialLedger, pauseForRecovery, recoveryCommand } from "./checkpoint.mjs";
import { periods, requireState as check } from "./periods.mjs";

process.umask(0o077);
const env = process.env;
const [command, ...args] = process.argv.slice(2);
check(env.PADDLE_ENVIRONMENT === "live" && env.AI_RECOVERY_DIR, "checkpoint_configuration");
if (["recovery-status", "recover-cold", "approve-recovery"].includes(command)) {
  console.log(JSON.stringify(recoveryCommand(env, command, ...args)));
} else {
  check(["init-empty", "recover-interrupted", "restore-new"].includes(command) && !args.length,
    "checkpoint_command");
  const authority = commercialLedger(env, command);
  // Publish only after binding the environment and pausing every paid operation.
  // A failure must leave the interrupted marker intact for operator review.
  const s = periods(authority.ledger, "live");
  pauseForRecovery(s, "offline_maintenance", "live", { command });
  authority.finish();
  console.log(JSON.stringify({ phase: "clean", spendingPaused: true, commercialGo: false }));
}
