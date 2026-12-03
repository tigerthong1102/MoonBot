import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { Environment, SignedDataVerifier } from "@apple/app-store-server-library";

const bundleId = "ai.startupbot.ios";
// Apple PKI https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
const fingerprint = "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const transactionId = /^[1-9][0-9]{0,31}$/;
const validDate = value => Number.isSafeInteger(value) && value > 0 && value <= Date.now() + 300_000;

function check(condition) {
  if (!condition) throw new Error("apple_sandbox_unverified");
}

function identifier(value, pattern) {
  check(typeof value === "string" && pattern.test(value));
  return value.toLowerCase();
}

function compactJWS(value) {
  check(typeof value === "string" && value.length <= 131072);
  const parts = value.split(".");
  check(parts.length === 3 && parts.every(part => part && Buffer.from(part,"base64url").toString("base64url") === part));
  const header = JSON.parse(Buffer.from(parts[0],"base64url").toString("utf8"));
  check(header.alg === "ES256" && header.crit === undefined && Array.isArray(header.x5c) && header.x5c.length === 3);
  return value;
}

async function evidence(read) {
  try { return Object.freeze(await read()); }
  catch { throw new Error("apple_sandbox_unverified"); }
}

export function appleSandboxVerifier(options) {
  const {enabled,productId,appAppleId,...extra} = options ?? {};
  if (Object.keys(extra).length || enabled !== true || typeof productId !== "string" || !/^[A-Za-z0-9._-]{1,100}$/.test(productId) ||
      !Number.isSafeInteger(appAppleId) || appAppleId <= 0)
    throw new Error("apple_sandbox_not_configured");
  const root = new X509Certificate(readFileSync(new URL("./apple-root-g3.pem",import.meta.url)));
  if (root.fingerprint256 !== fingerprint) throw new Error("apple_sandbox_not_configured");
  const verifier = new SignedDataVerifier([root.raw],true,Environment.SANDBOX,bundleId,appAppleId);

  async function transaction(signed) {
    const t = await verifier.verifyAndDecodeTransaction(compactJWS(signed));
    check(t.bundleId === bundleId && t.environment === Environment.SANDBOX && t.productId === productId);
    check(t.type === "Consumable" && t.quantity === 1 && t.transactionReason === "PURCHASE" &&
      t.inAppOwnershipType === "PURCHASED" && t.expiresDate === undefined && t.subscriptionGroupIdentifier === undefined &&
      t.advancedCommerceInfo === undefined && t.isUpgraded !== true && t.billingPlanType === undefined && t.commitmentInfo === undefined);
    check(validDate(t.purchaseDate) && validDate(t.signedDate) && t.purchaseDate <= t.signedDate);
    const id = identifier(t.transactionId,transactionId);
    check(t.originalTransactionId === id);
    const token = identifier(t.appAccountToken,uuid);
    const refunded = t.revocationDate !== undefined;
    if (refunded) {
      check(validDate(t.revocationDate) && t.purchaseDate <= t.revocationDate && t.revocationDate <= t.signedDate &&
        t.revocationType === "REFUND_FULL" && [undefined,0,1].includes(t.revocationReason) &&
        (t.revocationPercentage === undefined || t.revocationPercentage === 100000));
    } else {
      check(t.revocationReason === undefined && t.revocationType === undefined && t.revocationPercentage === undefined);
    }
    return {environment:Environment.SANDBOX,bundleId,productId,transactionId:id,appAccountToken:token,
      purchaseDate:t.purchaseDate,signedDate:t.signedDate,revocationDate:t.revocationDate ?? null};
  }

  return {
    verifyTransaction(signed, expected) {
      return evidence(async () => {
        const id = identifier(expected.transactionId,transactionId);
        const token = identifier(expected.appAccountToken,uuid);
        const result = await transaction(signed);
        check(result.transactionId === id && result.appAccountToken === token);
        return result;
      });
    },
    verifyNotification(signed) {
      return evidence(async () => {
        const n = await verifier.verifyAndDecodeNotification(compactJWS(signed));
        check(n.version === "2.0" && validDate(n.signedDate) && n.data?.appAppleId === appAppleId &&
          n.data.bundleId === bundleId && n.data.environment === Environment.SANDBOX &&
          n.data.signedRenewalInfo === undefined && n.summary === undefined && n.externalPurchaseToken === undefined &&
          n.appData === undefined && n.subtype === undefined);
        const notificationUUID = identifier(n.notificationUUID,uuid);
        check(n.notificationType === "ONE_TIME_CHARGE" || n.notificationType === "REFUND");
        const result = await transaction(n.data.signedTransactionInfo);
        check(result.signedDate <= n.signedDate);
        check((n.notificationType === "REFUND") === (result.revocationDate !== null));
        return {...result,notificationUUID,notificationType:n.notificationType,notificationSignedDate:n.signedDate};
      });
    },
  };
}
