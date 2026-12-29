// Adapted from stablyai/orca@d0ea8932dcc60124d16507afa9c7b3b31a541d27, src/main/ai-vault/scanners/codex/session-scanner-codex-non-user-origin.ts.
// Copyright (c) 2026 Lovecast Inc., MIT. See public/licenses/orca.txt.
// Branch fallback from src/main/ai-vault/parsing/session-record-fields.ts at the same revision.
const backgroundSources = new Set(["subagent", "internal"]);
const backgroundThreads = new Set(["subagent", "guardian_review", "memory_consolidation"]);

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function isBackgroundSession(payload: Record<string, unknown>): boolean {
  const thread = (text(payload.thread_source) ?? text(payload.threadSource))?.toLowerCase();
  if (thread === "user") return false;
  if (thread && backgroundThreads.has(thread)) return true;
  const source = payload.source;
  if (typeof source === "string") return backgroundSources.has(source.trim());
  if (!source || typeof source !== "object" || Array.isArray(source)) return false;
  const keys = Object.keys(source);
  return keys.length === 1 && backgroundSources.has(keys[0]!.trim());
}

export function sessionBranch(git: { branch?: unknown; current_branch?: unknown } | null | undefined): string {
  return text(git?.branch) ?? text(git?.current_branch) ?? "";
}
