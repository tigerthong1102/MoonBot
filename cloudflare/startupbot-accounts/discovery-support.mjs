const respond = (status, body) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });

export async function assist(env, operator, body) {
  const allowed = env.DISCOVERY_SUPPORT_IDS;
  if (
    typeof allowed !== "string" ||
    !operator ||
    !allowed
      .split(",")
      .map((x) => x.trim())
      .includes(operator)
  )
    return respond(403, { error: "forbidden" });
  if (
    Object.keys(body).length !== 3 ||
    !["topics", "alerts", "reset"].includes(body.reason) ||
    typeof body.ticket !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(body.ticket)
  )
    return respond(400, { error: "invalid_request" });
  const db = env.DB;
  const valid =
    " FROM discovery_help h JOIN discovery_preferences p ON h.owner=p.owner AND h.revision=p.revision WHERE h.ticket=? AND h.owner<>? AND h.expires>unixepoch()";
  const receipt = crypto.randomUUID();
  const [read, log, consumed] = await db.batch([
    db.prepare("SELECT p.settings" + valid).bind(body.ticket, operator),
    db
      .prepare("INSERT INTO discovery_access_log SELECT ?,?,?,unixepoch()" + valid)
      .bind(receipt, operator, body.reason, body.ticket, operator),
    db
      .prepare(
        "DELETE FROM discovery_help WHERE ticket=? AND EXISTS(SELECT 1 FROM discovery_access_log WHERE receipt=?)",
      )
      .bind(body.ticket, receipt),
  ]);
  if (!read.results?.length || !log.meta.changes || !consumed.meta.changes)
    return respond(404, { error: "not_available" });
  const { follow, mute, less = [], alerts, learn, measure } = JSON.parse(read.results[0].settings);
  return respond(200, { receipt, follow, less, mute, alerts, learn, measure });
}
