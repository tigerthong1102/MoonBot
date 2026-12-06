import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import { refreshZaloOaCredential } from "./zalo-oa-refresh.ts";
import { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";

it("verifies and durably replaces an OA token once using a revision-fenced write", async () => {
  const db = new DatabaseSync(":memory:"), oldRevision = "6a084fce-214e-454f-843a-19aed7e7e870";
  try {
    let stored = { appId: "1", accountId: "2", revision: oldRevision, value: { accessToken: "old-access", refreshToken: "old-refresh",
      appSecret: "app-secret", webhookSecret: "webhook-secret", expiresAt: 1800000000000 } };
    const credentials = { request: async (action: string, _app: string, _account: string, expected: string, value: typeof stored.value) => {
      if (action === "fence") return {};
      if (action === "get") return { credential: stored };
      expect(expected).toBe(oldRevision);
      stored = { ...stored, revision: "78b25cda-d0e2-4dc5-9f6a-c563187d8dae", value };
      return { revision: stored.revision };
    } } as unknown as ZaloOaDesktopCredentials;
    const request: typeof fetch = async url => new Response(JSON.stringify(String(url).includes("oauth.zaloapp.com")
      ? { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }
      : { error: 0, data: { oaid: "2", name: "Example OA" } }));
    const result = await refreshZaloOaCredential({ appId: "1", accountId: "2", signal: new AbortController().signal,
      credentials, ledger: createZaloOaRotationLedger(db), request, now: () => 1800000000000 });
    expect(result).toBe("rotated");
    expect(stored.value).toMatchObject({ accessToken: "new-access", refreshToken: "new-refresh", expiresAt: 1800003600000 });
  } finally { db.close(); }
});
