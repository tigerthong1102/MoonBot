import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { hostedWorkspaceConfigured } from "../enterprise.ts";
import { inBotShell } from "../headless/bot-shell.ts";
import { testRunSignal } from "../data-dir.ts";

// Environment checks only restrict read-only diagnostics. Never use them to authorize sends.
// Native Messages always targets the logged-in account, even with a custom HOME.
export function messagingOwnerHome(env: NodeJS.ProcessEnv, home = homedir, account = () => userInfo().homedir) {
  if (inBotShell(env) || testRunSignal(env) || env.SSH_CONNECTION || env.SSH_CLIENT ||
      hostedWorkspaceConfigured(env) || env.OPENMAUSBOT_URL || env.OMB_DATA_DIR !== undefined) return;
  try {
    const owner = realpathSync(account());
    if (realpathSync(home()) === owner && (env.HOME === undefined || realpathSync(env.HOME) === owner)) return owner;
  } catch { return; }
}
