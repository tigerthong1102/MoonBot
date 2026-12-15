import { serializeSignedCookie } from "better-call";
import type { ControlPlaneAuth } from "./auth";
import { HTTPError, JSON_HEADERS } from "./http";

export async function issueSession(
  request: Request,
  auth: ControlPlaneAuth,
  userId: string,
  extra: Record<string, unknown> = {},
  authorize?: (sessionId: string) => Promise<boolean>,
) {
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.findUserById(userId);
  if (!user?.emailVerified) throw new HTTPError(401, "unauthorized");
  const session = await internalAdapter.createSession(userId, false, {
    userAgent: request.headers.get("user-agent")?.slice(0, 256) ?? "",
    ipAddress: request.headers.get("cf-connecting-ip") ?? "",
  });
  try {
    if (authorize && !(await authorize(session.id))) throw new HTTPError(403, "authorization_expired");
    return await sessionResponse(request, auth, user, session.token, extra);
  } catch (error) {
    await internalAdapter.deleteSession(session.token);
    throw error;
  }
}

export async function sessionResponse(
  request: Request, auth: ControlPlaneAuth, user: object, token: string, extra: Record<string, unknown> = {},
) {
  const { authCookies, secret } = await auth.$context;
  const { name, attributes } = authCookies.sessionToken;
  const cookie = await serializeSignedCookie(name, token, secret, attributes);
  const signed = cookie.slice(name.length + 1).split(";")[0];
  if (request.headers.get("x-startupbot-web") === "1") {
    return new Response(JSON.stringify({ ...extra, user }), {
      headers: { ...JSON_HEADERS, "set-cookie": cookie },
    });
  }
  return new Response(JSON.stringify({ ...extra, user, token }), {
    headers: { ...JSON_HEADERS, "set-cookie": cookie, "set-auth-token": signed },
  });
}
