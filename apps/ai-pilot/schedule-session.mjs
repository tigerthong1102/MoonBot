import { digest } from "./ledger.mjs";

// Only narrows revocation. Authorization always requires an online issuer check.
// Unbound legacy grants must fail closed even when the issuer is offline.
export function affectedSchedule(owner, scope, binding, proof) {
  if (!scope) return true;
  if (scope.token && binding==="account") return false;
  if (scope.token) return !binding || binding === digest(scope.token);
  try {
    const data = JSON.parse(Buffer.from(proof.split(".")[0], "base64url").toString("utf8"));
    return (data.v !== 1 && data.v !== 2) || data.owner !== owner || typeof data.session !== "string" ||
      !data.session || data.session === scope.sessionId;
  } catch {
    return true;
  }
}
