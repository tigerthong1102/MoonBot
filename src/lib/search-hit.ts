/** The shortest query the sidebar searches messages for. */
export const MIN_QUERY = 2;

export function searchMatchText(hit: Pick<SearchHit, "snippet" | "matchStart" | "matchLength">, query = ""): string {
  return hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength) || query.trim();
}

export interface SearchHit {
  botId?: string;
  groupId?: string;
  name: string;
  threadId: string;
  task?: string;
  messageId: string;
  role: string;
  kind: string;
  from?: string;
  at: number;
  snippet: string;
  matchStart: number;
  matchLength: number;
  onActivePath: boolean;
}
