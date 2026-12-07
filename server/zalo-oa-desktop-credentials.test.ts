import { describe, expect, it } from "vitest";
import { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";

describe("OA desktop credential bridge", () => {
  it("matches replies to the request and rejects another account", async () => {
    let bridge: ZaloOaDesktopCredentials;
    bridge = new ZaloOaDesktopCredentials(message => {
      queueMicrotask(() => bridge.receive({ type: "openmausbot:zalo-oa-credential-result", requestId: message.requestId, ok: true,
        credential: { appId: "1", accountId: "9", revision: "6a084fce-214e-454f-843a-19aed7e7e870",
          value: { accessToken: "access", refreshToken: "refresh", appSecret: "secret", webhookSecret: "secret", expiresAt: 1800000000000 } } }));
      return true;
    });
    await expect(bridge.request("get", "1", "2")).rejects.toThrow("credential store unavailable");
  });
  it("fails closed when the desktop channel is unavailable", async () => {
    const bridge = new ZaloOaDesktopCredentials(() => false);
    await expect(bridge.request("get", "1", "2")).rejects.toThrow("credential store unavailable");
  });
});
