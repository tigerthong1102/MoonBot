// Modified for StartupBot.
import { pageTranscriptTitle } from "./published-page-transcript.ts";
import type { DatabaseSync } from "node:sqlite";

export interface SearchHit {
  threadId: string;
  messageId: string;
  at: number;
  role: string;
  kind: string;
  snippet: string;
  previewSafe: boolean;
  matchStart: number;
  matchLength: number;
  from?: string;
}

function matchSpan(text: string, needle: string): { start: number; length: number } | null {
  const folded = text.toLowerCase();
  const hit = folded.indexOf(needle);
  if (hit < 0) return null;
  if (folded.length === text.length) return { start: hit, length: needle.length };
  let at = 0, foldedAt = 0, start: number | undefined;
  for (const character of text) {
    const next = at + character.length;
    const foldedNext = foldedAt + character.toLowerCase().length;
    if (start === undefined && hit < foldedNext) start = at;
    if (hit + needle.length <= foldedNext) return { start: start!, length: next - start! };
    at = next;
    foldedAt = foldedNext;
  }
  return null;
}

export function searchMessagesInDatabase(
  database: DatabaseSync, query: string, limit = 40, threadId?: string, allowedThreads?: readonly string[], mobile = false,
): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle || allowedThreads?.length === 0 || (threadId && allowedThreads && !allowedThreads.includes(threadId))) return [];
  // SQLite's built-in lower() folds ASCII only; match the query and snippet's Unicode lowercase rules.
  database.function("omb_search_lower", { deterministic: true }, (value) => typeof value === "string" ? value.toLowerCase() : null);
  const pattern = `%${needle.replace(/([\\%_])/g, "\\$1")}%`;
  const scope = threadId ? "thread_id = ? AND " : allowedThreads ? "thread_id IN (SELECT value FROM json_each(?)) AND " : "";
  // A search match must not reveal a private URL absent from the displayed result.
  database.function("omb_page_title", { deterministic: true }, pageTranscriptTitle);
  const statement = database.prepare(
    // A separate scope prevents SQLite resolving the filter to the raw CJK index column messages.search_text.
    "SELECT * FROM (SELECT thread_id, id, at, role, kind, json_extract(json, '$.from.name') AS from_name, " +
      "CASE WHEN json_valid(json) THEN " +
      "json_extract(json, '$.draftBlock') IS NULL AND json_extract(json, '$.threadRef') IS NULL AND " +
      "json_extract(json, '$.comm') IS NULL AND json_extract(json, '$.inbox') IS NULL AND " +
      "json_extract(json, '$.relay') IS NULL AND json_extract(json, '$.peerAsk') IS NULL AND " +
      "json_extract(json, '$.peerPost') IS NULL AND json_extract(json, '$.reaction') IS NULL AND " +
      "json_extract(json, '$.webhookContent') IS NULL AND NOT coalesce(json_extract(json, '$.automated'),0) AND " +
      "NOT coalesce(json_extract(json, '$.relayed'),0) AND NOT coalesce(json_extract(json, '$.aside'),0) AND " +
      "NOT coalesce(json_extract(json, '$.webhookPost'),0) AND " +
      "(? = 0 OR (kind <> 'activity' AND " +
      "(role <> 'bot' OR json_extract(json, '$.turnId') IS NULL OR json_extract(json, '$.turnTerminal') IS 1))) " +
      "END AS preview_safe, " +
      "CASE WHEN NOT json_valid(json) THEN NULL WHEN json_type(json, '$.publishedPage') IS NOT NULL THEN " +
      "CASE WHEN json_type(json, '$.publishedPage.title') = 'text' THEN omb_page_title(json_extract(json, '$.publishedPage.title')) END " +
      "WHEN kind = 'activity' THEN json_extract(json, '$.tool.name') WHEN kind = 'text' THEN text END AS display_text FROM messages " +
      `WHERE ${scope}kind IN ('text', 'activity', 'app')) AS projected WHERE omb_search_lower(projected.display_text) LIKE ? ESCAPE '\\' ` +
      "ORDER BY at DESC LIMIT ?",
  );
  const scopeArgs = threadId ? [threadId] : allowedThreads ? [JSON.stringify(allowedThreads)] : [];
  const rows = statement.all(mobile ? 1 : 0, ...scopeArgs, pattern, limit) as Array<{
    thread_id: string;
    id: string;
    at: number;
    role: string;
    kind: string;
    display_text: string;
    preview_safe: number;
    from_name: string | null;
  }>;
  return rows.map((row) => {
    const haystack = row.display_text;
    const previewSafe = row.preview_safe === 1 && (row.role === "bot" || row.role === "user") &&
      !/<(?:attached-|file-ref)|\/api\/(?:published-pages|owner-page-files)\/|omb_page_code=/iu.test(haystack);
    if (!previewSafe) {
      return { threadId: row.thread_id, messageId: row.id, at: row.at, role: row.role, kind: row.kind,
        previewSafe, snippet: "", matchStart: 0, matchLength: 0 };
    }
    const hit = matchSpan(haystack, needle) ?? { start: 0, length: 0 };
    const start = Math.max(0, hit.start - 60);
    const end = Math.min(haystack.length, hit.start + hit.length + 90);
    const head = start > 0 ? "…" : "";
    const body = haystack.slice(start, end).replace(/\s+/g, " ").trim();
    const snippet = head + body + (end < haystack.length ? "…" : "");
    const folded = needle.replace(/\s+/g, " ");
    const match = matchSpan(snippet, folded);
    return {
      threadId: row.thread_id,
      messageId: row.id,
      at: row.at,
      role: row.role,
      kind: row.kind,
      previewSafe,
      snippet,
      matchStart: match?.start ?? head.length,
      matchLength: match?.length ?? 0,
      ...(row.from_name ? { from: row.from_name } : {}),
    };
  });
}
