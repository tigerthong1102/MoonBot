import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { eraseZaloPersonalAccount } from "./zalo-personal-removal.ts";

it("retains an uncertain send hold through removal and re-enrollment", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    const inbox = createZaloInbox(db);
    const scope = { adapter: "personal" as const, accountId: "123", conversationId: "123", senderId: "123", conversationType: "direct" as const, retentionDays: 7 };
    const grant = inbox.enroll(scope);
    db.exec("CREATE TABLE zalo_personal_send_receipts(accountId TEXT, grantId TEXT REFERENCES zalo_grants(grantId) ON DELETE CASCADE, state TEXT)");
    db.prepare("INSERT INTO zalo_personal_send_receipts VALUES(?,?,'unknown')").run("123", grant);
    eraseZaloPersonalAccount(db, "123");
    expect(inbox.grant(grant)).toBeUndefined();
    expect(db.prepare("SELECT * FROM zalo_personal_send_receipts").all()).toHaveLength(0);
    expect(db.prepare("SELECT accountId FROM zalo_personal_account_holds WHERE accountId=?").get("123")).toBeDefined();
    inbox.enroll(scope);
    eraseZaloPersonalAccount(db, "123");
    expect(db.prepare("SELECT accountId FROM zalo_personal_account_holds WHERE accountId=?").get("123")).toBeDefined();
  } finally { db.close(); }
});
