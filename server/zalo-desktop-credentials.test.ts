import { expect, it } from "vitest";
import { ZaloDesktopCredentials, type ZaloCredentialRequest } from "./zalo-desktop-credentials.ts";

it("moves credentials only on the private bridge and binds reads and deletion to the grant", async () => {
  const saved = new Map<string, string>();
  let bridge: ZaloDesktopCredentials;
  const send = (message: ZaloCredentialRequest) => {
    queueMicrotask(() => {
      const key = `${message.accountId}/${message.grantId}`;
      if (message.action === "put") saved.set(key, message.token!);
      if (message.action === "delete") saved.delete(key);
      bridge.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId, ok: true,
        ...(message.action === "get" && saved.has(key) ? { token: saved.get(key) } : {}) });
    });
    return true;
  };
  bridge = new ZaloDesktopCredentials(send);
  const grant = "71ab96cd-b118-4055-9f3f-d8d1b66ee901", other = "71ab96cd-b118-4055-9f3f-d8d1b66ee902";
  await bridge.request("put", "bot", grant, "1:fixture-secret");
  expect(await bridge.request("get", "bot", grant)).toBe("1:fixture-secret");
  expect(await bridge.request("get", "bot", other)).toBeUndefined();
  expect(await bridge.request("get", "other", grant)).toBeUndefined();
  await bridge.request("delete", "bot", grant);
  expect(await bridge.request("get", "bot", grant)).toBeUndefined();
});

it("fails closed when the desktop channel or response is unavailable", async () => {
  const unavailable = new ZaloDesktopCredentials(() => false);
  await expect(unavailable.request("get", "bot", "grant")).rejects.toThrow("credential store unavailable");
  let bridge: ZaloDesktopCredentials;
  bridge = new ZaloDesktopCredentials(message => {
    queueMicrotask(() => bridge.receive({ type: "openmausbot:zalo-credential-result", requestId: message.requestId, ok: true, token: "1:secret" }));
    return true;
  });
  await expect(bridge.request("delete", "bot", "grant")).rejects.toThrow("credential store unavailable");
});
