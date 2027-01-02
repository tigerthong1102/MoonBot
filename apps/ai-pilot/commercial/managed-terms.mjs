import { digest, Fault } from "../ledger.mjs";

// Increase this revision when the published /terms/#managed-ai conditions change.
// The audit row records acceptance of usage terms, never optional analytics consent.
export const managedTermsRevision = "2026-12-18.1";
const action = "managed_model_terms";
const subject = (s, owner) => digest(JSON.stringify([action, s.environment, owner, managedTermsRevision]));

export function acceptedTerms(s, owner) {
  return !!s.get("SELECT 1 FROM ai_history WHERE action=? AND subject=? LIMIT 1", action, subject(s, owner));
}

export function acceptTerms(s, owner, body) {
  s.ledger.tx(() => acceptTermsInTransaction(s, owner, body));
}

export function acceptTermsInTransaction(s, owner, body) {
  if (body.agree !== true || body.revision !== managedTermsRevision || !["vi", "en"].includes(body.language))
    throw new Fault(409, "model_terms_required");
  if (!acceptedTerms(s, owner))
    s.audit(action, subject(s, owner), { revision: managedTermsRevision, language: body.language });
}

export const managedPolicyUrl = url =>
  ["https://startupbot.ai/en/terms/", "https://startupbot.ai/en/terms"].includes(url);

// Called inside the transaction for the first verified Dodo payment only.
export function recordDodoTerms(s, contract, payment, revision, brand) {
  const proof = payment.consent;
  const policy = Array.isArray(proof?.policies) && proof.policies.length === 1 && proof.policies[0];
  const at = typeof proof?.at === "string" ? Date.parse(proof.at) : NaN;
  const order = s.get("SELECT created FROM orders WHERE id=? AND owner=?", contract.orderId, contract.owner);
  if (!order || !brand || policy?.brand_id !== brand || at < order.created - 30000 ||
      !Number.isFinite(at) || at > Date.now() + 300000 ||
      payment.order !== contract.orderId || payment.renewal || !policy?.brand_id ||
      !managedPolicyUrl(policy.terms_of_service))
    throw new Fault(409, "model_terms_required");
  // Offer reacceptance only after the original provider proof is valid.
  if (revision !== managedTermsRevision)
    throw Object.assign(new Fault(409, "hosted_terms_changed"), { orderId: contract.orderId, ends: payment.end });
  if (!acceptedTerms(s, contract.owner))
    s.audit(action, subject(s, contract.owner), { revision, source: "dodo", at, order: contract.orderId });
}

export function requireTerms(s, owner) {
  if (s.environment === "live" && !acceptedTerms(s, owner)) throw new Fault(409, "model_terms_required");
}
