import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloOaWebhookDoor } from "./zalo-oa-webhook-door.ts";

it("receives only signed OA messages for an approved sender through a bounded HTTP door", async () => {
  const db = new DatabaseSync(":memory:"), inbox = createZaloInbox(db);
  const grant = inbox.enroll({ adapter: "oa", accountId: "2", conversationId: "3", senderId: "3", conversationType: "direct", retentionDays: 1 });
  let enabled = true;
  const door = createZaloOaWebhookDoor(endpoint => enabled && endpoint === "a".repeat(24) ? { appId: "1", accountId: "2", secret: "secret", inbox,
    grantForSender: sender => sender === "3" ? grant : undefined } : undefined);
  const server = createServer((req, res) => { void door(req, res, new URL(req.url!, "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const time = String(Date.now()), raw = JSON.stringify({ app_id: "1", recipient: { id: "2" }, sender: { id: "3" },
      event_name: "user_send_text", timestamp: time, message: { msg_id: "m1", text: "xin chào" } });
    const signature = "mac=" + createHash("sha256").update("1").update(raw).update(time).update("secret").digest("hex");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks/zalo-oa/${"a".repeat(24)}`;
    const unknown = url.replace("a".repeat(24), "b".repeat(24));
    const denied = await new Promise<number>(resolve => {
      const pending = request(unknown, { method: "POST", headers: { "content-type": "application/json", "x-zevent-signature": signature } }, response => {
        resolve(response.statusCode!); response.resume(); pending.destroy();
      });
      pending.flushHeaders(); // The caller never sends a body.
    });
    expect(denied).toBe(404);
    const send = (sig: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-zevent-signature": sig }, body: raw });
    expect((await send(signature)).status).toBe(200);
    expect((await send(signature)).status).toBe(200);
    expect(inbox.read(grant)).toHaveLength(1);
    expect((await send("mac=" + "0".repeat(64))).status).toBe(403);
    enabled = false;
    expect((await send(signature)).status).toBe(404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
