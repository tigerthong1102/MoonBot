import { Fault } from "../ledger.mjs";

// The only paid inference supported here is a single, bounded text draft.
// Reject extra execution instructions before invoking any provider operation.
export function requireDraft(body, mobile = false) {
  const fields = mobile ? ["account", "period", "id", "model", "text"] : ["id", "model", "text"];
  if (
    !body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(body, key) && typeof body[key] === "string" && body[key].trim())
  ) throw new Fault(400, "invalid_draft");
}
