import type { IncomingMessage, ServerResponse } from "node:http";
import { onParsedBody } from "./http.ts";
import type { SessionRegistry, SessionRecord } from "../sessions.ts";

// One registry listener, not one listener per request. A ticket has already been
// consumed when the stream opens, so never replay it to check a live stream.
export function sessionLifetime(sessions: SessionRegistry) {
  const active = new Map<string, Set<ServerResponse>>();
  sessions.onSessionRevoked(id => {
    const responses = active.get(id);
    active.delete(id);
    // Let registered protocol handlers finish their own streams cleanly first.
    for (const response of responses ?? []) if (!response.writableEnded) response.destroy();
  });
  return (req: IncomingMessage, res: ServerResponse, session: SessionRecord, allowed: () => boolean, consumed?: (req: IncomingMessage, id: string) => boolean) => {
    const { id } = session;
    if (req.method !== "GET" && req.method !== "HEAD") {
      // A route may itself revoke the caller (logout). Preserve its acknowledgement.
      onParsedBody(req, () => {
        if (!sessions.record(id)) {
          if (session.expiresAt > Date.now() && consumed?.(req, id)) return null;
          return { status: 401, error: "Your session ended. Sign in again." };
        }
        return allowed() ? null : { status: 403, error: "Access changed during the request" };
      });
      return;
    }
    const responses = active.get(id) ?? new Set<ServerResponse>();
    responses.add(res);
    active.set(id, responses);
    let timer: NodeJS.Timeout;
    function expire() {
      const left = session.expiresAt - Date.now();
      if (left <= 0) res.destroy();
      else timer = setTimeout(expire, Math.min(left, 2_147_483_647)).unref();
    }
    const release = () => {
      clearTimeout(timer);
      responses.delete(res);
      if (!responses.size && active.get(id) === responses) active.delete(id);
      res.off("finish", release);
      res.off("close", release);
    };
    res.once("finish", release);
    res.once("close", release);
    expire();
  };
}
