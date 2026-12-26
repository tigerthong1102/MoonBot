import { join } from "node:path";
import { homedir } from "node:os";
import { inBotShell } from "./headless/bot-shell.ts";
import { testRunSignal } from "./data-dir.ts";
import { forwardedSms } from "./imessage/sms-inbox.ts";
import { starterInbox } from "./email/starter.ts";

export async function runTextingCli(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log([
      "startupbot texting messages-access",
      "startupbot texting inbox-status BOT_ID",
      "startupbot texting first-inbox BOT_ID --receive-only",
      "First-time AgentMail setup creates one US-hosted receive-only inbox. No personal email is sent.",
      "Use an existing operator account for additional bots. See docs/verification/texting.md.",
    ].join("\n"));
    return 0;
  }
  if (process.platform !== "darwin" || inBotShell(process.env) || testRunSignal(process.env) ||
      process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.OMB_HOSTED_WORKSPACE ||
      process.env.OPENMAUSBOT_URL || process.env.OMB_DATA_DIR) {
    console.error("Use a local macOS owner terminal with the default workspace.");
    return 2;
  }
  try {
    if (args.length === 1 && args[0] === "messages-access") {
      const access = forwardedSms().access!();
      console.log(JSON.stringify({ access, scope: "current process", contentRead: false }));
      return access === "ready" ? 0 : 1;
    }
    const create = args.length === 3 && args[0] === "first-inbox" && args[2] === "--receive-only";
    if (!create && !(args[0] === "inbox-status" && args.length === 2)) throw new Error("Invalid command");
    const root = join(homedir(), ".startupbot", "texting");
    const result = await starterInbox(root, args[1]!, create);
    console.log(JSON.stringify(result));
    return 0;
  } catch {
    console.error("Unable to verify the original inbox. Keep the reservation and do not repeat registration.");
    return 1;
  }
}
