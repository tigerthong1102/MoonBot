import { expect, it } from "vitest";
import { ZaloPersonalDesktopCredentials, type ZaloPersonalCredentialRequest } from "./zalo-personal-desktop-credentials.ts";

it("binds a write response to the requested revision and expiry", async () => {
  let sent!: ZaloPersonalCredentialRequest;
  const bridge = new ZaloPersonalDesktopCredentials(message => { sent = message; return true; });
  const revision = "71ab96cd-b118-4055-9f3f-d8d1b66ee900", before = Date.now();
  const pending = bridge.request("put", "123", null, "fixture", revision);
  expect(sent.newRevision).toBe(revision); expect(sent.expiresAt).toBeGreaterThanOrEqual(before + 14000);
  expect(bridge.receive({ type: "openmausbot:zalo-personal-credential-result", requestId: sent.requestId, ok: true, revision })).toBe(true);
  await expect(pending).resolves.toEqual({ revision });
});

it("rejects a response with a different revision", async () => {
  let sent!: ZaloPersonalCredentialRequest;
  const bridge = new ZaloPersonalDesktopCredentials(message => { sent = message; return true; });
  const pending = bridge.request("put", "123", null, "fixture");
  bridge.receive({ type: "openmausbot:zalo-personal-credential-result", requestId: sent.requestId, ok: true, revision: "71ab96cd-b118-4055-9f3f-d8d1b66ee900" });
  await expect(pending).rejects.toThrow();
});
