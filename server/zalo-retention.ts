import { homedir } from "node:os";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { openZaloPrivateDatabase } from "./zalo-private-database.ts";
import { createZaloWebhookPilot } from "./zalo-webhook.ts";
import { zaloPairingEnabled } from "./routes/zalo-official.ts";

export function attachZaloRetention(server: Pick<Server, "once">, desktop: boolean, home = homedir) {
  if (!desktop) return;
  function sweep() {
    if (process.platform === "win32" && !zaloPairingEnabled()) return;
    let db;
    try {
      const ownerHome = home();
      lstatSync(join(ownerHome, ".startupbot-qualification", "zalo-official", "inbox.sqlite"));
      db = openZaloPrivateDatabase(ownerHome, "inbox.sqlite");
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_webhook_endpoints'").get()) {
        createZaloWebhookPilot(db).purgeExpired();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Zalo private inbox cleanup could not run.");
    } finally { db?.close(); }
  }
  server.once("listening", () => {
    sweep();
    const timer = setInterval(sweep, 5 * 60_000);
    timer.unref();
    server.once("close", () => clearInterval(timer));
  });
}
