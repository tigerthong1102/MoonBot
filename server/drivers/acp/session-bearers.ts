import { agentsBearerOf, type AcpMcpServer } from "../turn-mcp.ts";

export function sessionBearers(enabled: boolean) {
  const held = new Map<string, { sessionId: string; bearer: string | null }>();
  return {
    changed(threadId: string, cursor: string | null, servers: AcpMcpServer[]): boolean {
      const last = enabled ? held.get(threadId) : undefined;
      return last !== undefined && last.sessionId === cursor && last.bearer !== agentsBearerOf(servers);
    },
    opened(threadId: string, sessionId: string, servers: AcpMcpServer[]): void {
      if (enabled) held.set(threadId, { sessionId, bearer: agentsBearerOf(servers) });
    },
  };
}
