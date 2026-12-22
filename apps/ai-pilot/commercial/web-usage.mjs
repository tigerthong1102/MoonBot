// Mount inside the web gateway *after* it verifies the cookie and resolves
// /v1/me with the same issuer as the paid ledger. The browser supplies no
// account selector. readUsage is a private server capability, never a URL.
export async function webPlanResponse(request, { session, user, owner }, readUsage) {
  const reply = (data, status = 200) => Response.json(data, {
    status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
  const origin = "https://app.startupbot.ai";
  if (request.method !== "GET" || request.url !== origin + "/api/account-usage") return reply({}, 404);
  if ((request.headers.has("origin") && request.headers.get("origin") !== origin) ||
      (request.headers.has("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site") !== "same-origin"))
    return reply({}, 403);
  const valid = () => typeof session?.id === "string" && !!session.id &&
    request.headers.get("x-startupbot-session") === session.id &&
    Number.isSafeInteger(session.exp) && session.exp > Date.now() &&
    user?.emailVerified === true && typeof user.id === "string" && !!user.id &&
    session.userId === user.id && typeof owner === "string" && !!owner;
  if (!valid()) return reply({}, 401);
  const id = user.id;
  let plan;
  try {
    plan = await readUsage(id);
  } catch {
    return reply({}, 503);
  }
  if (request.signal.aborted || !valid() || id !== user.id) return reply({}, 401);
  const result = { account: owner, sessionId: session.id };
  if (plan?.active === true && Number.isSafeInteger(plan.end) && plan.end > Date.now() &&
      typeof plan.name === "string" && plan.name.trim() && plan.name.length <= 100) {
    result.commercial = { name: plan.name, end: plan.end, active: true };
  }
  return reply(result);
}
