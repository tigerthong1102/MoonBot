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
  if (body.agree !== true || body.revision !== managedTermsRevision || !["vi", "en"].includes(body.language))
    throw new Fault(409, "model_terms_required");
  s.ledger.tx(() => {
    if (!acceptedTerms(s, owner))
      s.audit(action, subject(s, owner), { revision: managedTermsRevision, language: body.language });
  });
}

export function requireTerms(s, owner) {
  if (s.environment === "live" && !acceptedTerms(s, owner)) throw new Fault(409, "model_terms_required");
}
