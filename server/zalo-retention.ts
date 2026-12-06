import { homedir } from "node:os";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { openZaloPrivateDatabase } from "./zalo-private-database.ts";
import { createZaloWebhookPilot } from "./zalo-webhook.ts";
import { createZaloInbox } from "./zalo-inbox.ts";
import { zaloPairingEnabled } from "./routes/zalo-official.ts";

export function attachZaloRetention(server: Pick<Server, "once">, desktop: boolean, home = homedir) {
  if (!desktop) return;
  function sweep() {
    if (process.platform === "win32" && !zaloPairingEnabled()) return;
    let ownerHome: string;
    try { ownerHome = home(); }
    catch { console.warn("Zalo private inbox cleanup could not run."); return; }
    const files = process.platform === "win32" ? ["inbox.sqlite"] as const : ["inbox.sqlite", "oa-inbox.sqlite"] as const;
    for (const file of files) {
      let db;
      try {
        lstatSync(join(ownerHome, ".startupbot-qualification", "zalo-official", file));
        db = openZaloPrivateDatabase(ownerHome, file);
        if (file === "oa-inbox.sqlite") {
          if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_events'").get()) createZaloInbox(db).purgeExpired();
        } else if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_webhook_endpoints'").get()) {
          createZaloWebhookPilot(db).purgeExpired();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Zalo private inbox cleanup could not run.");
      } finally { db?.close(); }
    }
  }
  server.once("listening", () => {
    sweep();
    const timer = setInterval(sweep, 5 * 60_000);
    timer.unref();
    server.once("close", () => clearInterval(timer));
  });
}
