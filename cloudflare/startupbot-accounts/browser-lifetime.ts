import type { ControlPlaneAuth } from "../control-plane/src/auth";

type Identity = NonNullable<Awaited<ReturnType<ControlPlaneAuth["api"]["getSession"]>>>;

// Only approved device grants used by the browser worker are eligible.
// An account page, desktop or phone session must retain its own expiration.
export async function renewBrowserGrant(
  req: Request, db: D1Database, auth: ControlPlaneAuth, identity: Identity,
) {
  const {user, session} = identity;
  if (!user.emailVerified || req.headers.get("user-agent") !== "StartupBot Web" ||
      session.userAgent !== "StartupBot Web") return;
  const now = Date.now();
  const remaining = session.expiresAt.getTime() - now;
  const day = 86400000;
  if (!(remaining > 0 && remaining < 150 * day)) return;
  const grant = await db.prepare("SELECT 1 FROM sb_device_session WHERE sessionId=?").bind(session.id).first();
  if (!grant || session.expiresAt.getTime() <= Date.now()) return;
  const { internalAdapter } = await auth.$context;
  // Update the existing token only. Never mint another token for a revoked session.
  await internalAdapter.updateSession(session.token, { expiresAt: new Date(now + 180 * day) });
}
