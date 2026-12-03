import { randomUUID } from "node:crypto";
import { validateWalletIssuer } from "./accounts.mjs";
import { digest, Fault } from "./ledger.mjs";

const bundleId = "ai.startupbot.ios";
const identifier = (value) => typeof value === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(value);
const retryId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function appleSandboxIntents(ledger, settings) {
  const { enabled, appAppleId, productId, catalogVersion, creditMicros, accountOrigin, ...extra } = settings ?? {};
  if (
    enabled !== true ||
    Object.keys(extra).length ||
    !Number.isSafeInteger(appAppleId) ||
    appAppleId <= 0 ||
    !identifier(productId) ||
    !identifier(catalogVersion) ||
    !Number.isSafeInteger(creditMicros) ||
    creditMicros <= 0 ||
    creditMicros > 1_000_000_000
  )
    throw new Fault(503, "apple_sandbox_not_configured");

  return async function issue(bearer, request) {
    const { requestId, productId: requestedProduct, catalogVersion: requestedVersion, ...other } = request ?? {};
    if (Object.keys(other).length || typeof requestId !== "string" || !retryId.test(requestId))
      throw new Fault(400, "invalid_apple_intent");
    if (requestedProduct !== productId || requestedVersion !== catalogVersion)
      throw new Fault(409, "apple_intent_conflict");
    if (typeof bearer !== "string") throw new Fault(401, "invalid_pilot_token");
    const owner = ledger.authenticate(bearer);
    if (bearer.startsWith("sbpilot_session_")) {
      if (!accountOrigin) throw new Fault(503, "account_unavailable");
      await validateWalletIssuer(ledger, accountOrigin, fetch, bearer, owner);
    }
    const retryHash = digest(requestId.toLowerCase());
    return ledger.tx(() => {
      if (ledger.authenticate(bearer) !== owner) throw new Fault(401, "invalid_pilot_token");
      ledger.db.exec(`CREATE TABLE IF NOT EXISTS apple_sandbox_intents(
        retryHash TEXT PRIMARY KEY NOT NULL, appAccountToken TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL REFERENCES users(id), bundleId TEXT NOT NULL, appAppleId INTEGER NOT NULL,
        productId TEXT NOT NULL, catalogVersion TEXT NOT NULL,
        creditMicros INTEGER NOT NULL CHECK(creditMicros BETWEEN 1 AND 1000000000), created INTEGER NOT NULL
      ) STRICT`);
      ledger.db
        .prepare(
          `INSERT INTO apple_sandbox_intents
        (retryHash,appAccountToken,owner,bundleId,appAppleId,productId,catalogVersion,creditMicros,created)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(retryHash) DO NOTHING`,
        )
        .run(
          retryHash,
          randomUUID(),
          owner,
          bundleId,
          appAppleId,
          productId,
          catalogVersion,
          creditMicros,
          Date.now(),
        );
      const row = ledger.db
        .prepare(
          `SELECT appAccountToken FROM apple_sandbox_intents
        WHERE retryHash=? AND owner=? AND bundleId=? AND appAppleId=? AND productId=? AND catalogVersion=? AND creditMicros=?`,
        )
        .get(retryHash, owner, bundleId, appAppleId, productId, catalogVersion, creditMicros);
      if (!row) throw new Fault(409, "apple_intent_conflict");
      return {
        environment: "Sandbox",
        bundleId,
        productId,
        catalogVersion,
        creditMicros,
        appAccountToken: row.appAccountToken,
      };
    });
  };
}
