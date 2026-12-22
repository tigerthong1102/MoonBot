type Agent = { kind: "bot"; id: string } | { kind: "twin"; stamp: string };
type RequestScope = {
  owner: string;
  agent: Readonly<Agent>;
  room: string;
  seq: number;
  action: "use" | "download";
};

/**
 * Bind a tool in the trusted host to one selected message and one agent.
 * Keep the session and approval policy in the host. The agent gets only
 * the returned function, with no arguments for redirecting its authority.
 */
export function bindInboxAgentAction(
  scope: RequestScope,
  authorize: (request: Readonly<RequestScope>) => Promise<boolean>,
  authenticatedFetch: (path: "/api/saved", init: RequestInit) => Promise<Response>,
) {
  const { owner, room, seq, action } = scope;
  const agent = Object.freeze(scope.agent.kind === "bot"
    ? { kind: "bot" as const, id: scope.agent.id }
    : { kind: "twin" as const, stamp: scope.agent.stamp });
  const request = Object.freeze({ owner, agent, room, seq, action });
  let consumed = false;
  return async () => {
    if (consumed) throw Error("approval_used");
    consumed = true;
    if (await authorize(request) !== true) throw Error("approval_required");
    const result = await authenticatedFetch("/api/saved", {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/json", "x-inbox-sender": owner },
      body: JSON.stringify({ room, seq, action, agent }),
    });
    if (!result.ok) throw Error("unavailable");
    if (action === "use") {
      const receipt = await result.json() as { ok?: boolean } | null;
      if (receipt?.ok !== true) throw Error("unavailable");
      return { ok: true as const };
    }
    // Do not forward response headers, cookies or redirects to the agent.
    const disposition = result.headers.get("content-disposition");
    if (!result.body || !disposition?.startsWith("attachment;")) throw Error("unavailable");
    return { body: result.body, disposition };
  };
}
