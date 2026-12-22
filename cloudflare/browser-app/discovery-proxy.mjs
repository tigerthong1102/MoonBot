// Only called after the app's origin, session-header, identity and mutation checks.
export async function proxyDiscovery(account, session, body, json) {
  if (session.temporary) return json({ error: "account_required" }, 403);
  if (!body || typeof body.action !== "string") return json({ error: "invalid_update" }, 400);
  const response = await account("/v1/discovery", body, session.token);
  if (!response.ok)
    return json(
      { error: "refresh_required" },
      [400, 401, 403, 409, 429].includes(response.status) ? response.status : 503,
    );
  return json(await response.json());
}
