import type { ZaloOaDesktopCredentials } from "./zalo-oa-desktop-credentials.ts";
import type { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";
import { rotateZaloOaToken } from "./zalo-oa-token.ts";
import { verifyZaloOaIdentity } from "./zalo-oa-identity.ts";

/** Rotate a scoped OA credential once; uncertain outcomes are quarantined by the durable ledger. */
export async function refreshZaloOaCredential(options: { appId: string; accountId: string; signal: AbortSignal;
  credentials: ZaloOaDesktopCredentials; ledger: ReturnType<typeof createZaloOaRotationLedger>; request?: typeof fetch; now?: () => number; allowed?: () => boolean }) {
  const now = options.now ?? Date.now, request = options.request ?? fetch, allowed = options.allowed ?? (() => true);
  try {
    if (!allowed()) return "unavailable" as const;
    await options.credentials.request("fence", "0", "0");
    const before = (await options.credentials.request("get", options.appId, options.accountId)).credential;
    if (!allowed() || !before || options.signal.aborted) return "unavailable" as const;
    const started = now();
    let expected: typeof before.value | undefined, expectedRevision: string | undefined;
    return await rotateZaloOaToken({ appId: options.appId, accountId: options.accountId, secretKey: before.value.appSecret,
      refreshToken: before.value.refreshToken, signal: options.signal, ledger: options.ledger, request,
      async saveReplacement(tokens, signal) {
        const expiresAt = started + tokens.expiresIn * 1000;
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= now()) throw Error();
        await verifyZaloOaIdentity(options.accountId, tokens.accessToken, signal, request);
        if (!allowed() || signal.aborted || expiresAt <= now()) throw Error();
        expected = {
          ...before.value, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt,
        };
        const saved = await options.credentials.request("put", options.appId, options.accountId, before.revision, expected);
        if (!allowed() || !saved.revision) throw Error();
        expectedRevision = saved.revision;
      },
      async readStoredRefreshToken() {
        const stored = (await options.credentials.request("get", options.appId, options.accountId)).credential;
        if (!stored || !expected || stored.revision !== expectedRevision || stored.value.accessToken !== expected.accessToken ||
          stored.value.refreshToken !== expected.refreshToken || stored.value.appSecret !== expected.appSecret ||
          stored.value.webhookSecret !== expected.webhookSecret || stored.value.expiresAt !== expected.expiresAt) throw Error();
        return stored.value.refreshToken;
      },
    });
  } catch { return "unavailable" as const; }
}
