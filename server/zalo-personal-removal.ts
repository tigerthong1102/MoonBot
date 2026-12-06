import type { DatabaseSync } from "node:sqlite";
import { createZaloInbox } from "./zalo-inbox.ts";
import { zaloWrite } from "./zalo-write.ts";

// An uncertain provider send can complete after logout or after the account is reconnected.
// Keep the minimal account-level safety hold independently of credentials and grants.
export function eraseZaloPersonalAccount(db: DatabaseSync, accountId: string) {
  const inbox = createZaloInbox(db);
  db.exec("CREATE TABLE IF NOT EXISTS zalo_personal_account_holds(accountId TEXT PRIMARY KEY)");
  return zaloWrite(db, () => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_auto_quota'").get())
      db.prepare("DELETE FROM zalo_personal_auto_quota WHERE accountId=?").run(accountId);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_auto_daily'").get())
      db.prepare("DELETE FROM zalo_personal_auto_daily WHERE accountId=?").run(accountId);
    const receipts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_send_receipts'").get();
    if (receipts && db.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND state='unknown' LIMIT 1").get(accountId))
      db.prepare("INSERT OR IGNORE INTO zalo_personal_account_holds VALUES(?)").run(accountId);
    return inbox.revokeAccount("personal", accountId);
  });
}
