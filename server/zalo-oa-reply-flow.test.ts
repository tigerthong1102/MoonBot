import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { createZaloOaRuntimeHost } from "./zalo-oa-runtime-host.ts";

it("receives a signed message, previews it and sends one owner-approved OA reply", async () => {
  const home = mkdtempSync(join(tmpdir(), "oa-reply-flow-")); let sent = 0, replyEnabled = false, failSend = false;
  const credentials = { request: async (action: string) => action === "get" ? { credential: { value: {
    accessToken: "private-token", webhookSecret: "hook", expiresAt: Date.now() + 60000 } } } : {} } as unknown as ZaloOaDesktopCredentials;
  const request: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/getoa")) return Response.json({ error: 0, data: { oaid: "2", name: "OA" } });
    sent++; expect(init?.headers).toMatchObject({ access_token: "private-token" });
    if (failSend) throw Error("network");
    return Response.json({ error: 0, data: { user_id: "3", message_id: "receipt" } });
  };
  const host = createZaloOaRuntimeHost({ credentials, enabled: () => true, replyEnabled: () => replyEnabled,
    publicBase: "https://example.test", home: () => home, request });
  const server = createServer((req, res) => { void host.door(req, res, new URL(req.url!, "http://localhost")); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const binding = await host.activate("1", "2", new AbortController().signal); expect(binding).toBeDefined();
    const path = new URL(binding!.url).pathname, url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
    const sendIncoming = (messageId: string) => {
      const time = Date.now(), raw = JSON.stringify({ app_id: "1", recipient: { id: "2" }, sender: { id: "3" }, event_name: "user_send_text",
        timestamp: String(time), message: { msg_id: messageId, text: "question" } });
      const signature = "mac=" + createHash("sha256").update("1").update(raw).update(String(time)).update("hook").digest("hex");
      return fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-zevent-signature": signature }, body: raw });
    };
    expect((await sendIncoming("first")).status).toBe(200);
    const grantId = host.approve("1", "2", "3", 7)!; expect(grantId).toBeTruthy();
    expect((await sendIncoming("source")).status).toBe(200);
    expect(host.previewReply("1", "2", grantId, "source", "answer")).toBeUndefined();
    expect(sent).toBe(0); replyEnabled = true;
    const preview = host.previewReply("1", "2", grantId, "source", "answer")!;
    expect(JSON.stringify(preview)).not.toContain("private-token");
    const input = { grantId, sourceId: "source", ...preview };
    expect(await host.sendReply("1", "2", input, new AbortController().signal)).toEqual({ state: "acknowledged" });
    expect(await host.sendReply("1", "2", input, new AbortController().signal)).toEqual({ state: "changed" });
    expect(sent).toBe(1);
    expect(host.status("1", "2")?.replyHeld).toBe(false);
    expect((await sendIncoming("source2")).status).toBe(200);
    const second = host.previewReply("1", "2", grantId, "source2", "another")!;
    failSend = true;
    expect(await host.sendReply("1", "2", { grantId, sourceId: "source2", ...second }, new AbortController().signal)).toEqual({ state: "unknown" });
    expect(host.status("1", "2")?.replyHeld).toBe(true);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); host.close(); rmSync(home, { recursive: true, force: true }); }
});
