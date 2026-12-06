import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { receiveZaloOaText } from "./zalo-oa-inbound.ts";

describe("OA webhook text admission", () => {
  it("authenticates exact bytes and only persists a matching granted OA conversation once", () => {
    const time = 1_800_000_000_000, db = new DatabaseSync(":memory:");
    try {
      const inbox = createZaloInbox(db, () => time);
      const grantId = inbox.enroll({ adapter: "oa", accountId: "2", conversationId: "3", senderId: "3", conversationType: "direct", retentionDays: 1 });
      const rawBody = Buffer.from(JSON.stringify({ app_id: "1", recipient: { id: "2" }, sender: { id: "3" },
        event_name: "user_send_text", timestamp: String(time), message: { msg_id: "m1", text: "xin chào" } }));
      const signature = "mac=" + createHash("sha256").update("1").update(rawBody).update(String(time)).update("secret").digest("hex");
      const input = { rawBody, signature, appId: "1", accountId: "2", secret: "secret", grantId, inbox, now: time };
      expect(receiveZaloOaText(input)).toBe("accepted");
      expect(receiveZaloOaText(input)).toBe("accepted");
      expect(inbox.read(grantId)).toHaveLength(1);
      expect(receiveZaloOaText({ ...input, secret: "wrong" })).toBe("invalid");
      expect(receiveZaloOaText({ ...input, rawBody: Buffer.from(rawBody.toString().replace("xin", "abc")) })).toBe("invalid");
      expect(receiveZaloOaText({ ...input, accountId: "9" })).toBe("invalid");
      const unsupported = Buffer.from(JSON.stringify({ app_id: "1", recipient: { id: "2" }, event_name: "user_send_image", timestamp: String(time) }));
      const unsupportedSignature = "mac=" + createHash("sha256").update("1").update(unsupported).update(String(time)).update("secret").digest("hex");
      expect(receiveZaloOaText({ ...input, rawBody: unsupported, signature: unsupportedSignature })).toBe("ignored");
      expect(receiveZaloOaText({ ...input, rawBody: unsupported, signature })).toBe("invalid");
      expect(inbox.read(grantId)).toHaveLength(1);
      const changed = Buffer.from(rawBody.toString().replace("xin chào", "đã sửa"));
      const changedSignature = "mac=" + createHash("sha256").update("1").update(changed).update(String(time)).update("secret").digest("hex");
      expect(receiveZaloOaText({ ...input, rawBody: changed, signature: changedSignature })).toBe("invalid");
      const otherSender = Buffer.from(rawBody.toString().replace('"sender":{"id":"3"}', '"sender":{"id":"4"}'));
      const otherSignature = "mac=" + createHash("sha256").update("1").update(otherSender).update(String(time)).update("secret").digest("hex");
      expect(receiveZaloOaText({ ...input, rawBody: otherSender, signature: otherSignature })).toBe("ignored");
      const botGrant = inbox.enroll({ adapter: "official", accountId: "2", conversationId: "3", senderId: "3", conversationType: "direct", retentionDays: 1 });
      expect(receiveZaloOaText({ ...input, grantId: botGrant })).toBe("ignored");
      expect(inbox.read(botGrant)).toHaveLength(0);
      db.exec("BEGIN");
      expect(receiveZaloOaText(input)).toBe("unavailable");
      db.exec("ROLLBACK");
      inbox.revoke(grantId);
      expect(receiveZaloOaText(input)).toBe("ignored");
    } finally { db.close(); }
  });
});
