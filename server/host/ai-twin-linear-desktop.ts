import type { Message } from "../store.ts";
import type { TwinOwnerHistoryCursor, TwinOwnerHistoryPage } from "../ai-twin-owner-history.ts";
import { fingerprintDesktopTwinRows, type TwinReceiptFingerprint } from "../desktop-twin-provenance.ts";
import { isFreshStart } from "../fresh-start.ts";
import { MAX_TWIN_HISTORY_MESSAGES } from "../twin-evidence-limits.ts";
import type { TwinEvidenceBatch } from "./ai-twin-evidence-checkpoints.ts";

type Checkpoint = {
  position: number; last: string | null; fresh?: string;
  rows: TwinReceiptFingerprint[]; selected: Set<string>; bytes: number; status: "scanning" | "ready" | "denied" | "too_large" | "unsupported";
};
type Result = { status: "scanning" | "denied" | "too_large" | "workspace_changed" } | { status: "ready"; path: Message[]; fingerprints: TwinReceiptFingerprint[] };

const markerPayloads = new Map<string, string>([["activity", "tool"], ["digest", "digest"], ["options", "card"]]);
const markerFields = new Set(["id", "at", "parentId", "kind", "role", "text", "turnId", "requestMessageId"]);
function supportedLine(line: Message) {
  if (line.kind === "text" || line.kind === "compaction") {
    return !line.card && !line.peerAsk && !line.peerPost && !line.webhookPost && !line.automation && !line.routineRun &&
      !line.roomRequest && !line.fromApp && !line.relayed && !line.via;
  }
  if (line.role !== "bot") return false;
  const payload = markerPayloads.get(line.kind);
  return payload && Object.keys(line).every(key => markerFields.has(key) || key === payload || (line.kind === "digest" && key === "turnSucceeded"));
}

export function createDesktopLinearHistory() {
  const entries = new Map<string, Checkpoint>();
  let bytes = 0;
  let restarted = false;
  let interruptedDuringRead = false;
  let expiry: NodeJS.Timeout | undefined;
  let generation: { epoch: string; witness: string; redaction: string } | undefined;
  function forget(thread: string) {
    bytes -= entries.get(thread)?.bytes ?? 0;
    entries.delete(thread);
  }
  function clear() {
    clearTimeout(expiry);
    entries.clear();
    generation = undefined;
    restarted = false;
    interruptedDuringRead = false;
    bytes = 0;
  }
  function check(thread: string, epoch: string, witness: string, redaction: string,
    read: (cursor: TwinOwnerHistoryCursor, limit: number) => TwinOwnerHistoryPage | null,
    hydrate: (last: string, ids: ReadonlySet<string>, fresh?: string) => Message[] | null | "budget",
    prove: (rows: readonly TwinReceiptFingerprint[]) => boolean,
    authorized: () => boolean, batch?: TwinEvidenceBatch, saved = false): Result {
    if (!generation || generation.epoch !== epoch || generation.witness !== witness || generation.redaction !== redaction) {
      const interrupted = generation?.epoch === epoch && generation.redaction === redaction && generation.witness !== witness &&
        (interruptedDuringRead || [...entries.values()].some(entry => entry.status === "scanning" && entry.position > 0));
      const pause = interrupted && restarted;
      clear();
      generation = { epoch, witness, redaction };
      restarted = interrupted && !pause;
      if (pause) return { status: "workspace_changed" };
    }
    let state = entries.get(thread);
    if (!state) {
      if (!batch) return { status: "scanning" };
      if (entries.size >= 32) return { status: "too_large" };
      state = { position: 0, last: null, rows: [], selected: new Set(), bytes: 0, status: "scanning" };
      entries.set(thread, state);
    }
    clearTimeout(expiry);
    expiry = setTimeout(clear, 60_000).unref();
    if (!authorized()) { interruptedDuringRead ||= Boolean(batch); forget(thread); return { status: "scanning" }; }
    const deadline = performance.now() + 8;
    for (let pages = 0; batch && state.status === "scanning" && pages < 4 && batch.remainingMessages > 0; pages++) {
      const limit = Math.min(128, saved ? Math.floor(batch.remainingMessages / 2) : batch.remainingMessages);
      if (!limit) break;
      const page = read({ source: "sqlite", position: state.position }, limit);
      if (!page || page.restarted || !page.messages.length || page.messages.length > limit ||
          (page.next && (page.next.source !== "sqlite" || page.next.position <= state.position))) {
        state.status = "too_large";
        break;
      }
      batch.remainingMessages -= page.messages.length;
      const users: Message[] = [];
      for (const line of page.messages) {
        if (typeof line.id !== "string" || !line.id || line.id.length > 160 || line.parentId !== state.last || !["user", "bot", "system"].includes(line.role) ||
            !supportedLine(line)) {
          state.status = "unsupported";
          break;
        }
        state.last = line.id;
        if (isFreshStart(line)) { state.selected.clear(); state.fresh = line.id; }
        if (line.role !== "user") continue;
        users.push(line);
        state.selected.add(line.id);
        if (line.replyToId) {
          if (typeof line.replyToId !== "string" || line.replyToId.length > 160) { state.status = "unsupported"; break; }
          state.selected.add(line.replyToId);
        }
      }
      if (state.status !== "scanning") break;
      if (users.length) {
        if (state.rows.length + users.length > MAX_TWIN_HISTORY_MESSAGES || state.selected.size > MAX_TWIN_HISTORY_MESSAGES) {
          state.status = "unsupported"; break;
        }
        if (saved) batch.remainingMessages -= users.length;
        const fingerprints = fingerprintDesktopTwinRows(users);
        if (!fingerprints || !prove(fingerprints)) { state.status = "denied"; break; }
        const added = users.reduce((n, row) => n + 192 + Buffer.byteLength(row.id) + Buffer.byteLength(row.replyToId ?? ""), 0);
        if (bytes + added > 4 * 1024 * 1024) { state.status = "too_large"; break; }
        bytes += added;
        state.bytes += added;
        state.rows.push(...fingerprints);
      }
      if (!authorized()) { interruptedDuringRead ||= Boolean(batch); forget(thread); return { status: "scanning" }; }
      if (!page.next) state.status = state.rows.length ? "ready" : "denied";
      else state.position = page.next.position;
      if (performance.now() >= deadline) break;
    }
    if (!authorized()) { interruptedDuringRead ||= Boolean(batch); forget(thread); return { status: "scanning" }; }
    if (state.status !== "ready") {
      if (state.status !== "scanning") {
        bytes -= state.bytes;
        state.bytes = 0;
        state.selected.clear();
        state.rows = [];
      }
      return { status: state.status === "unsupported" ? "too_large" : state.status };
    }
    const required = state.selected.size + (saved ? state.rows.length : 0);
    if (batch && required > batch.remainingMessages) return { status: "scanning" };
    if (batch) batch.remainingMessages -= required;
    if (!state.last || !prove(state.rows)) { forget(thread); return { status: "denied" }; }
    const path = hydrate(state.last, state.selected, state.fresh);
    if (!authorized()) { interruptedDuringRead ||= Boolean(batch); forget(thread); return { status: "scanning" }; }
    if (path === "budget") return { status: "scanning" };
    if (!path || path.some(line => line.kind !== "text")) { state.status = path ? "unsupported" : "too_large"; return { status: "too_large" }; }
    return { status: "ready", path, fingerprints: state.rows };
  }
  return {
    check, clear, forget, unsupported: (thread: string) => entries.get(thread)?.status === "unsupported", known: (thread: string) => entries.has(thread),
    retain(active: ReadonlySet<string>) { for (const thread of entries.keys()) if (!active.has(thread)) forget(thread); },
  };
}
