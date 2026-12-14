import { Fault } from "../ledger.mjs";

export function requireDraft(body, mobile = false, supportsRevisions = false) {
  const invalid = () => { throw new Fault(400, "invalid_draft"); };
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
  const fields = mobile ? ["account", "period", "id", "model", "text"] : ["id", "model", "text"];
  if (!fields.every((key) => Object.hasOwn(body, key) && typeof body[key] === "string" && body[key].trim()))
    invalid();
  const count = Object.keys(body).length;
  if (count === fields.length) return;

  // Only the account editor supplies the last answer for a bounded text revision.
  if (
    mobile || supportsRevisions !== true || count !== fields.length + 2 ||
    !Object.hasOwn(body, "task") || !["reply", "summary", "plan"].includes(body.task) ||
    !Object.hasOwn(body, "previous") || typeof body.previous !== "string" ||
    Buffer.byteLength(body.text) + Buffer.byteLength(body.previous) > 12000
  ) invalid();
}
