/** User-selected text and pin order. No image bytes, auth material or approval capability. */
export type ReviewPin = { key: string; label: string };
export type ReviewNote = { id: string; text: string; done: boolean };
export type WorkspaceReview = { revision: string; pins: ReviewPin[]; folded: boolean; notes: ReviewNote[] };
export const REVIEW_PATH = "/api/workspace-review";

export function emptyReview(): WorkspaceReview {
  return { revision: crypto.randomUUID(), pins: [], folded: false, notes: [] };
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function fields(x: unknown, names: string[]): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x) &&
    Object.keys(x).length === names.length && names.every(n => Object.hasOwn(x, n));
}
function printable(s: unknown, max: number): s is string {
  return typeof s === "string" && s.length <= max && !!s.trim() &&
    !/[\ud800-\udfff\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s) &&
    !Array.from(s).some(c => c.charCodeAt(0) < 32 && !"\r\n\t".includes(c));
}
export function validReview(x: unknown): x is WorkspaceReview {
  return fields(x, ["revision", "pins", "folded", "notes"]) && typeof x.revision === "string" &&
    uuid.test(x.revision) && typeof x.folded === "boolean" &&
    Array.isArray(x.pins) && x.pins.length <= 64 &&
    x.pins.every(p => fields(p, ["key", "label"]) && printable(p.key, 180) &&
      /^(bot|group|folder):[^\r\n\t]+$/u.test(p.key) && printable(p.label, 160) && !/[\r\n\t]/u.test(p.label)) &&
    new Set(x.pins.map(p => p.key)).size === x.pins.length &&
    Array.isArray(x.notes) && x.notes.length <= 24 &&
    x.notes.every(n => fields(n, ["id", "text", "done"]) && typeof n.id === "string" &&
      uuid.test(n.id) && printable(n.text, 2048) && typeof n.done === "boolean") &&
    new Set(x.notes.map(n => n.id.toLowerCase())).size === x.notes.length &&
    new TextEncoder().encode(JSON.stringify(x)).length <= 96 * 1024;
}

export function changeReview(current: WorkspaceReview, incoming: unknown) {
  if (!validReview(incoming)) return { status: 422, error: "invalid_review" } as const;
  if (incoming.revision !== current.revision) return { status: 409, error: "review_changed" } as const;
  return { status: 200, review: { ...incoming, revision: crypto.randomUUID() } } as const;
}
