import { messagingOwnerHome } from "./imessage/owner-workspace.ts";
import { forwardedSms } from "./imessage/sms-inbox.ts";

export async function runTextingCli(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("startupbot texting messages-access");
    return 0;
  }
  if (process.platform !== "darwin" || !messagingOwnerHome(process.env)) {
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
