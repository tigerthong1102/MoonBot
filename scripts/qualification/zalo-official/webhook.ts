import { homedir } from "node:os";
import { ZaloOfficialError } from "../../../server/zalo-official.ts";
import { manageZaloWebhook, startZaloWebhookHost } from "../../../server/zalo-webhook-host.ts";

async function main() {
  const [action, confirmation, ...extra] = process.argv.slice(2);
  if (extra.length || (action === "configure" ? confirmation !== "--confirm-dedicated-bot" :
      confirmation !== undefined || (action !== "serve" && action !== "check"))) {
    process.stderr.write("Cách dùng: webhook.ts serve | check | configure --confirm-dedicated-bot\n");
    process.exitCode = 2;
    return;
  }
  process.umask(0o077);
  if (action === "serve") {
    const port = Number(process.env.STARTUPBOT_ZALO_WEBHOOK_PORT ?? "8784");
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("invalid-port");
    const receiver = await startZaloWebhookHost(homedir(), port, () => process.stderr.write("retention-cleanup-failed\n"));
    let stop!: () => void;
    const stopped = new Promise<void>(resolve => { stop = resolve; });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      process.stdout.write(`ready http://127.0.0.1:${receiver.port}\n`);
      await stopped;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      await receiver.close();
    }
    return;
  }
  if (action !== "configure" && action !== "check") return;
  const status = await manageZaloWebhook({
    action, home: homedir(),
    accountId: process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID ?? "",
    token: process.env.STARTUPBOT_ZALO_OFFICIAL_BOT_TOKEN ?? "",
    origin: process.env.STARTUPBOT_ZALO_WEBHOOK_ORIGIN ?? "",
  });
  process.stdout.write(status + "\n");
  if (status !== "provider-reachable") process.exitCode = 1;
}

void main().catch((error: unknown) => {
  const known = ["pilot-disabled", "invalid-public-origin", "invalid-port", "unsafe-home", "unsafe-directory", "unsafe-journal"];
  const code = error instanceof ZaloOfficialError ? error.code :
    error instanceof Error && known.includes(error.message) ? error.message : "webhook-command-failed";
  process.stderr.write(code + "\n");
  process.exitCode = 1;
});
