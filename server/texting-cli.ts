// The desktop also launches bot tools. No CLI command may probe chat.db, invoke
// Apple Events, consume a draft or acquire an owner capability on its behalf.
const recovery = "Check Messages for prior delivery. Verify the existing conversation and recipients in Messages. " +
  "Do not resend. For a bot number, open Settings → Your account → Texting, then verify the sender in a private iMessage.";

export function firstMessageRefusal(error: unknown): string {
  return (error instanceof Error && error.message === "mac_route_existing"
    ? "First contact blocked because a conversation already exists. "
    : "Local Messages automation is unavailable. ") + recovery;
}

export function runFirstMessageCli(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("Use the desktop to link your bot. " + recovery);
    return 0;
  }
  console.error("The CLI cannot send. " + firstMessageRefusal(undefined));
  return 2;
}

export function runTextingCli(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("startupbot texting messages-access");
    return 0;
  }
  if (args.length !== 1 || args[0] !== "messages-access") {
    console.error("Use startupbot texting --help. Set up bot email in Settings.");
    return 2;
  }
  console.log(JSON.stringify({ access: "unavailable", contentRead: false, reason: "local_broker_required",
    guidance: "Use the bot number in Settings → Your account → Texting. No Mac Messages permission is needed." }));
  return 1;
}
