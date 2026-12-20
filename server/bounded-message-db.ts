import { decodeChatMessage as parse } from "./harness/reply-opening.ts";
import { MAX_TWIN_HISTORY_MESSAGES } from "./twin-evidence-limits.ts";
import { existsSync } from "node:fs";
import type { StatementSync } from "node:sqlite";
import type { Message } from "./store.ts";
import { isFreshStart } from "./fresh-start.ts";
import { MAX_BOUNDED_SCREEN_BYTES, MAX_BOUNDED_SCREEN_TOTAL_BYTES } from "./bounded-message-limits.ts";

type Tail = { messages: Message[]; activeLeafId: string | null; hasMore: boolean };
type Meta = { id: string; kind: string; role: string; size: number; small_json: string | null };
type Bounded = { message: Message; screenBytes: number };

export function createBoundedMessageReads(prepared: (sql: string) => StatementSync) {
  function readRoomPulse(threadId: string, before?: string) {
    const row = prepared(`
      SELECT m.role, m.kind, CASE WHEN m.kind = 'activity' AND json_valid(m.json)
        THEN json_type(m.json, '$.tool.ok') END AS tool_ok
      FROM thread_state AS t
      JOIN messages AS leaf ON leaf.thread_id = t.thread_id AND leaf.id = t.active_leaf_id
      JOIN messages AS m ON m.thread_id = t.thread_id AND m.id = CASE
        WHEN leaf.id = ? AND json_valid(leaf.json) THEN json_extract(leaf.json, '$.parentId')
        ELSE leaf.id END
      WHERE t.thread_id = ?`).get(before ?? null, threadId);
    if (row?.tool_ok === "false") return "issue" as const;
    if (row?.kind !== "text") return;
    return row.role === "user" ? "request" as const : "reply" as const;
  }

  function boundedMessage(threadId: string, id: string, kind: string, role: string, size: number, maxRowBytes: number, omitBotText = false): Bounded | null {
    const screen = size > maxRowBytes && kind === "screen" && role === "bot";
    const botText = omitBotText && size > maxRowBytes && kind === "text" && role === "bot";
    if (size > maxRowBytes && (!(screen || botText) || size > MAX_BOUNDED_SCREEN_BYTES)) return null;
    const sql = screen ? "SELECT CASE WHEN kind = 'screen' AND role = 'bot' AND octet_length(json) <= ? THEN json_remove(json, '$.png') ELSE NULL END AS json, octet_length(json) AS actual_size FROM messages WHERE thread_id = ? AND id = ?" : botText ? "SELECT CASE WHEN kind = 'text' AND role = 'bot' AND octet_length(json) <= ? THEN json_remove(json, '$.text') ELSE NULL END AS json, octet_length(json) AS actual_size FROM messages WHERE thread_id = ? AND id = ?" : "SELECT json, octet_length(json) AS actual_size FROM messages WHERE thread_id = ? AND id = ?";
    const row = (screen || botText ? prepared(sql).get(MAX_BOUNDED_SCREEN_BYTES, threadId, id) : prepared(sql).get(threadId, id)) as { json: string | null; actual_size: number } | undefined;
    if (!row?.json || Buffer.byteLength(row.json) > maxRowBytes || (!(screen || botText) && row.actual_size > maxRowBytes)) return null;
    const message = parse(row.json);
    if (message.kind !== kind || message.role !== role) return null;
    return { message, screenBytes: screen || botText ? row.actual_size : 0 };
  }

  function readBoundedThreadTail(threadId: string, legacyFile: string, limit: number, maxRowBytes: number, budget?: { rows: number; bytes: number }): Tail {
    const rows = prepared("SELECT id, kind, role, octet_length(json) AS size, CASE WHEN octet_length(json) <= ? THEN json ELSE NULL END AS small_json FROM messages WHERE thread_id = ? ORDER BY rowid DESC LIMIT ?")
      .all(budget ? 0 : maxRowBytes, threadId, Math.min(limit + 1, budget?.rows ?? Infinity)) as Meta[];
    if (budget) {
      const capped = budget.rows <= limit && rows.length === budget.rows;
      budget.rows -= rows.length;
      const bytes = rows.reduce((sum, row) => sum + row.size, 0);
      if (bytes > budget.bytes || capped) {
        budget.bytes = Math.max(0, budget.bytes - bytes);
        return { messages: [], activeLeafId: null, hasMore: true };
      }
      budget.bytes -= bytes;
    }
    if (!rows.length) return { messages: [], activeLeafId: null, hasMore: !prepared("SELECT 1 FROM cleared_transcripts WHERE thread_id = ?").get(threadId) && existsSync(legacyFile) };
    const hasMore = rows.length > limit;
    if (hasMore) rows.length = limit;
    const state = prepared("SELECT active_leaf_id FROM thread_state WHERE thread_id = ?").get(threadId) as { active_leaf_id: string | null } | undefined;
    const activeLeafId = state?.active_leaf_id ?? rows[0]?.id ?? null;
    const largeScreens = rows.filter(row => row.size > maxRowBytes && row.kind === "screen" && row.role === "bot").reduce((total, row) => total + row.size, 0);
    if (largeScreens > MAX_BOUNDED_SCREEN_TOTAL_BYTES) return { messages: [], activeLeafId, hasMore: true };
    const messages: Message[] = [];
    let screenBytes = 0;
    for (const row of rows.reverse()) {
      const result: Bounded | null = row.small_json ? { message: parse(row.small_json), screenBytes: 0 } : boundedMessage(threadId, row.id, row.kind, row.role, row.size, maxRowBytes);
      if (!result || result.message.kind !== row.kind || result.message.role !== row.role) return { messages: [], activeLeafId, hasMore: true };
      screenBytes += result.screenBytes;
      if (screenBytes > MAX_BOUNDED_SCREEN_TOTAL_BYTES) return { messages: [], activeLeafId, hasMore: true };
      messages.push(result.message);
    }
    return { messages, activeLeafId, hasMore };
  }

  function readBoundedActivePath(threadId: string, leaf: string, limit: number, maxRowBytes: number, omitBotText = false, targets?: readonly string[], unresolved?: (line: Message, referenced: ReadonlySet<string>) => boolean, budget?: { rows: number; bytes: number }, suffix = false): Message[] | null {
    const path: Message[] = [], seen = new Set<string>();
    let screenBytes = 0;
    const wanted = targets && new Map(targets.map(target => [target, 2]));
    const referenced = new Set<string>();
    let scannedBytes = 0;
    let id: string | null = leaf;
    while (id) {
      if (seen.has(id)) return null;
      if (seen.size >= limit) {
        if (suffix && !targets && !budget && !unresolved) break;
        return null;
      }
      seen.add(id);
      if (budget && (budget.rows <= 0 || budget.bytes <= 0)) return null;
      if (budget) budget.rows--;
      const row = prepared("SELECT kind, role, octet_length(json) AS size, CASE WHEN octet_length(json) <= ? THEN json ELSE NULL END AS small_json FROM messages WHERE thread_id = ? AND id = ?").get(Math.min(maxRowBytes, budget?.bytes ?? maxRowBytes), threadId, id) as Omit<Meta, "id"> | undefined;
      if (row && budget) {
        if (row.size > budget.bytes) { budget.bytes = 0; return null; }
        budget.bytes -= row.size;
      }
      if (!row || (row.size > maxRowBytes && row.role === "bot" && (row.kind === "screen" || (omitBotText && row.kind === "text")) && screenBytes + row.size > MAX_BOUNDED_SCREEN_TOTAL_BYTES)) return null;
      if (wanted) {
        scannedBytes += row.size;
        if (scannedBytes > 16 * 1024 * 1024) return null;
      }
      const bounded: Bounded | null = row.small_json ? { message: parse(row.small_json), screenBytes: 0 } : boundedMessage(threadId, id, row.kind, row.role, row.size, maxRowBytes, omitBotText);
      if (!bounded || bounded.message.kind !== row.kind || bounded.message.role !== row.role) return null;
      screenBytes += bounded.screenBytes;
      if (screenBytes > MAX_BOUNDED_SCREEN_TOTAL_BYTES) return null;
      const message: Message = bounded.message;
      if (unresolved?.(message, referenced)) return null;
      if (unresolved && message.replyToId) referenced.add(message.replyToId);
      let parent = message.parentId;
      if (parent === undefined) {
        const previous = prepared("SELECT id FROM messages WHERE thread_id = ? AND rowid < (SELECT rowid FROM messages WHERE thread_id = ? AND id = ?) ORDER BY rowid DESC LIMIT 1")
          .get(threadId, threadId, id) as { id: string } | undefined;
        parent = previous?.id ?? null;
      }
      const depth = wanted?.get(id);
      if (!wanted || depth !== undefined) {
        path.push(message.parentId === undefined ? { ...message, parentId: parent } : message);
        if (wanted && depth && message.replyToId) wanted.set(message.replyToId, Math.max(wanted.get(message.replyToId) ?? 0, depth - 1));
      }
      if (isFreshStart(message)) break;
      id = parent;
    }
    return path.reverse();
  }

  function readSavedSourcePath(threadId: string, targets: readonly string[], unresolved?: (line: Message, referenced: ReadonlySet<string>) => boolean, budget?: { rows: number; bytes: number }): Message[] | null {
    const state = prepared("SELECT active_leaf_id FROM thread_state WHERE thread_id = ?").get(threadId) as { active_leaf_id: string | null } | undefined;
    return state?.active_leaf_id ? readBoundedActivePath(threadId, state.active_leaf_id, 32_768, 16_384, true, targets, unresolved, budget) : null;
  }

  function readTwinLinearEvidence(threadId: string, last: string | null, users: ReadonlySet<string>): Message[] | null {
    const leaf = prepared("SELECT active_leaf_id FROM thread_state WHERE thread_id = ?").get(threadId) as { active_leaf_id: string | null } | undefined;
    if (!last || leaf?.active_leaf_id !== last || users.size > 128) return null;
    const messages: Message[] = [];
    for (const id of users) {
      const row = prepared("SELECT json FROM messages WHERE thread_id = ? AND id = ? AND octet_length(json) <= 16384").get(threadId, id) as { json: string } | undefined;
      if (!row) return null;
      try {
        const message = parse(row.json);
        if (message.id !== id || message.role !== "user" || message.kind !== "text") return null;
        messages.push(message);
      } catch { return null; }
    }
    return messages;
  }

  function readDesktopLinearEvidence(thread: string, last: string, ids: ReadonlySet<string>, fresh?: string, maxBytes = 16 * 1024 * 1024): Message[] | null | "budget" {
    if (ids.size > MAX_TWIN_HISTORY_MESSAGES || prepared("SELECT active_leaf_id FROM thread_state WHERE thread_id=?").get(thread)?.active_leaf_id !== last) return null;
    const after = fresh ? prepared("SELECT rowid AS pos FROM messages WHERE thread_id=? AND id=?").get(thread, fresh)?.pos : 0;
    if (typeof after !== "number") return null;
    const selected = JSON.stringify([...ids]);
    if (maxBytes < 16 * 1024 * 1024) {
      const size = prepared("SELECT coalesce(sum(octet_length(json)),0) AS bytes FROM messages WHERE thread_id=? AND rowid>? AND id IN (SELECT value FROM json_each(?))")
        .get(thread, after, selected)?.bytes;
      if (typeof size !== "number") return null;
      if (size > maxBytes) return "budget";
    }
    const rows = prepared("SELECT id,kind,role,CASE WHEN octet_length(json)<=16384 THEN json END AS json FROM messages WHERE thread_id=? AND rowid>? AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
      .iterate(thread, after, selected);
    const path: Message[] = [], seen = new Set<string>();
    let bytes = 0;
    for (const row of rows) {
      if (typeof row.json !== "string" || (bytes += Buffer.byteLength(row.json)) > 16 * 1024 * 1024) return null;
      const line = parse(row.json);
      if (line.id !== row.id || line.role !== row.role || line.kind !== row.kind ||
          (line.role === "user" && line.replyToId && !seen.has(line.replyToId))) return null;
      path.push(line);
      seen.add(line.id);
    }
    return path.length === ids.size ? path : null;
  }
  return { readRoomPulse, readDesktopLinearEvidence, readTwinLinearEvidence, readBoundedThreadTail, readBoundedActivePath, readSavedSourcePath };
}
