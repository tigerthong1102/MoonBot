import { inBotShell } from "./headless/bot-shell.ts";
import { testRunSignal } from "./data-dir.ts";
import { forwardedSms } from "./imessage/sms-inbox.ts";

export async function runTextingCli(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("startupbot texting messages-access");
    return 0;
  }
  if (process.platform !== "darwin" || inBotShell(process.env) || testRunSignal(process.env) ||
      process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.OMB_HOSTED_WORKSPACE ||
      process.env.OPENMAUSBOT_URL || process.env.OMB_DATA_DIR) {
    console.error("Use a local macOS owner terminal with the default workspace.");
    return 2;
  }
  if (args.length !== 1 || args[0] !== "messages-access") {
    console.error("Use startupbot texting --help. Set up bot email in Settings.");
    return 2;
  }
  const access = forwardedSms().access!();
  console.log(JSON.stringify({ access, scope: "current process", contentRead: false }));
  return access === "ready" ? 0 : 1;
}
