import type { ControlPlaneAuth } from "../control-plane/src/auth";
import { HTTPError, json, readBoundedJSON } from "../control-plane/src/http";
import {
  constantTimeEqual, digest, enrollment, hashPassword, matchingCounter, recoveryCodes, verifyPassword, z,
} from "../control-plane/src/standalone-crypto";
import { attempt, challenge, cleanup, consume, invalid, limit } from "./challenge";
import { issueSession } from "./session";
import { trusted, remember, trustedDevices } from "./trusted-devices";
import { type AccountEnv, checkBreach, validatePassword } from "./password";

const freshWindow = 10 * 60_000;
const paths = new Set([
  "email-otp/send-verification-otp", "sign-in/email-otp", "sign-in/email", "two-factor/verify",
  "email-otp/request-password-reset", "email-otp/reset-password", "set-password", "change-password",
  "two-factor/enable", "two-factor/verify-totp", "two-factor/disable", "two-factor/generate-backup-codes",
]);
const requestSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()).optional(),
  name: z.string().trim().max(128).optional(),
  type: z.literal("sign-in").optional(),
  otp: z.string().regex(/^\d{8}$/).optional(),
  code: z.string().trim().max(64).optional(),
  challengeId: z.string().length(40).optional(),
  password: z.string().max(128).optional(),
  currentPassword: z.string().max(128).optional(),
  newPassword: z.string().max(128).optional(),
});
type Body = z.infer<typeof requestSchema>;
interface Security {
  userId: string;
  email: string;
  revision: string;
  password: string;
  required: number;
  totp: string | null;
  backups: string | null;
  pendingTotp: string | null;
  pendingSession: string | null;
  pendingExpiry: number | null;
}

function badRequest(): never {
  throw new HTTPError(400, "invalid_request");
}

async function security(env: Env, email: string) {
  return env.DB.prepare(`SELECT s.*, u.email,
      EXISTS (SELECT 1 FROM sb_require_mfa WHERE userId=s.userId) AS required
    FROM sb_security s JOIN "user" u ON s.userId=u.id
    WHERE u.email=? AND u.emailVerified=1`).bind(email).first<Security>();
}

async function current(req: Request, auth: ControlPlaneAuth) {
  const session = await auth.api.getSession({ headers: req.headers, query: { disableCookieCache: true, disableRefresh: true } });
  return session?.user.emailVerified ? session : null;
}

async function fresh(req: Request, env: Env, auth: ControlPlaneAuth) {
  const session = await current(req, auth);
  if (!session || Date.now() - session.session.createdAt.getTime() > freshWindow) return null;
  const active = await env.DB.prepare(`SELECT 1 FROM session s LEFT JOIN sb_device_session d ON s.id=d.sessionId
    WHERE s.id=? AND d.sessionId IS NULL`).bind(session.session.id).first();
  return active ? session : null;
}

export async function requireSecureSession(req: Request, env: Env, auth: ControlPlaneAuth) {
  const session = await fresh(req, env, auth);
  return session && await security(env, session.user.email) ? session : null;
}

async function login(req: Request, env: Env, auth: ControlPlaneAuth, userId: string,
  revision: string | null, rememberDevice = false) {
  // A competing enrollment/reset must invalidate even an in-flight login.
  const response = await issueSession(req, auth, userId, {}, async sessionId => {
    return !!await env.DB.prepare(`SELECT 1 FROM session s LEFT JOIN sb_security a ON s.userId=a.userId
      WHERE s.id=? AND a.revision IS ?`).bind(sessionId, revision).first();
  });
  return rememberDevice && revision ? remember(req, response, env, userId, revision) : response;
}

async function passwordMatches(env: Env, email: string, account: Security | null, password?: string) {
  if (!password) badRequest();
  await limit(env, "password", email, 10, 15 * 60_000);
  if (!account) {
    await hashPassword(password);
    invalid();
  }
  if (!await verifyPassword({ hash: account.password, password })) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sb_password_failure VALUES (?,?)").bind(account.userId, now + 15 * 60_000),
      env.DB.prepare(`DELETE FROM sb_trusted_device WHERE userId=?
        AND (SELECT count(*) FROM sb_password_failure WHERE userId=? AND expires>?)>=3`)
        .bind(account.userId, account.userId, now),
    ]);
    invalid();
  }
  if (account.required && !account.totp) invalid();
  return account;
}

async function factor(env: Env, account: Security, code?: string) {
  const { userId, revision, totp, backups } = account;
  if (!totp || !code) invalid();
  await limit(env, "factor", userId, 10, 5 * 60_000);
  if (/^\d{6}$/.test(code)) {
    const counter = await matchingCounter(env, userId, totp, code);
    const result = await env.DB.prepare(`UPDATE sb_security SET lastCounter=?
      WHERE userId=? AND revision=? AND lastCounter<?`).bind(counter, userId, revision, counter).run();
    if (!result.meta.changes) invalid();
    return;
  }
  if (!backups) invalid();
  const hashes: string[] = JSON.parse(backups);
  const candidate = await digest(env, "backup", userId, code);
  const rest = hashes.filter(hash => !constantTimeEqual(hash, candidate));
  if (rest.length === hashes.length) invalid();
  const result = await env.DB.prepare(`UPDATE sb_security SET backups=?
    WHERE userId=? AND revision=? AND backups=?`).bind(JSON.stringify(rest), userId, revision, backups).run();
  if (!result.meta.changes) invalid();
}

// Each cleanup runs in the same D1 transaction and only if the guarded write won.
async function rotate(env: Env, userId: string, revision: string, write: D1PreparedStatement,
  keepSession = "", recovery = false) {
  const guard = " AND EXISTS (SELECT 1 FROM sb_security WHERE userId=? AND revision=?)";
  const remove = (sql: string, ...args: string[]) => env.DB.prepare(sql + guard).bind(...args, userId, revision);
  const [change] = await env.DB.batch([
    write,
    remove("DELETE FROM session WHERE userId=? AND id<>?", userId, keepSession),
    remove("DELETE FROM mobile_schedule_sessions WHERE owner=?", userId),
    remove("DELETE FROM sb_device WHERE approvedBy=?", userId),
    remove("DELETE FROM sb_trusted_device WHERE userId=?", userId),
    remove("DELETE FROM sb_password_failure WHERE userId=?", userId),
    ...(recovery ? [remove("DELETE FROM sb_passkey WHERE userId=?", userId)] : []),
  ]);
  if (!change.meta.changes) invalid();
}

async function enrollPassword(env: Env, userId: string, password: string) {
  const revision = crypto.randomUUID();
  const write = env.DB.prepare("INSERT OR IGNORE INTO sb_security (userId,password,revision) VALUES (?,?,?)")
    .bind(userId, await hashPassword(password), revision);
  await rotate(env, userId, revision, write);
  return revision;
}

async function signup(req: Request, env: AccountEnv, auth: ControlPlaneAuth, body: Body) {
  const { email, password, otp } = body;
  if (!email || !otp || (req.headers.get("x-startupbot-web") === "1" && password === undefined)) badRequest();
  if (password !== undefined) validatePassword(password, email);
  const row = await attempt(env, { purpose: "signup", email }, otp);
  if (password) await checkBreach(env, password);
  if (await security(env, email)) invalid();
  const { internalAdapter } = await auth.$context;
  const existing = await internalAdapter.findUserByEmail(email);
  if (!existing && !password && env.STARTUPBOT_REQUIRE_PASSWORD === "on") throw new HTTPError(400, "password_required");
  await consume(env, row);
  if (!existing && password) {
    // Never leave a new OTP-only account behind if password enrollment fails.
    const userId = crypto.randomUUID();
    const revision = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)')
        .bind(userId, body.name ?? "", email, now, now),
      env.DB.prepare("INSERT INTO sb_security (userId,password,revision) VALUES (?,?,?)")
        .bind(userId, await hashPassword(password), revision),
    ]);
    return login(req, env, auth, userId, revision, true);
  }
  const user = existing?.user ?? await internalAdapter.createUser({
    email, emailVerified: true, name: body.name ?? "", image: null,
  }, { method: "email-otp" });
  if (!user.emailVerified) invalid();
  const revision = password ? await enrollPassword(env, user.id, password) : null;
  return login(req, env, auth, user.id, revision, true);
}

async function reset(req: Request, env: Env, account: Security, password: string, recovery: boolean) {
  const revision = crypto.randomUUID();
  const write = env.DB.prepare(`UPDATE sb_security SET password=?, revision=?,
    pendingTotp=NULL, pendingBackups=NULL, pendingSession=NULL, pendingExpiry=NULL
    WHERE userId=? AND revision=?`).bind(await hashPassword(password), revision, account.userId, account.revision);
  await rotate(env, account.userId, revision, write, "", recovery);
  const response = json({ success: true });
  return account.totp ? response : remember(req, response, env, account.userId, revision);
}

async function settings(req: Request, env: Env, auth: ControlPlaneAuth, path: string, body: Body) {
  const session = await fresh(req, env, auth);
  if (!session) throw new HTTPError(403, "reauthenticate");
  const { id: userId, email } = session.user;
  const sessionId = session.session.id;
  const account = await security(env, email);
  if (path === "set-password") {
    if (account || !body.newPassword) badRequest();
    validatePassword(body.newPassword, email);
    await checkBreach(env, body.newPassword);
    const revision = await enrollPassword(env, userId, body.newPassword);
    return login(req, env, auth, userId, revision, true);
  }
  if (!account) invalid();
  if (path !== "two-factor/verify-totp") {
    await passwordMatches(env, email, account, path === "change-password" ? body.currentPassword : body.password);
  }
  if (path === "change-password") {
    if (!body.newPassword) badRequest();
    validatePassword(body.newPassword, email);
    await checkBreach(env, body.newPassword);
    if (account.totp) await factor(env, account, body.code);
    return reset(req, env, account, body.newPassword, false);
  }
  if (path === "two-factor/enable") {
    if (account.totp) badRequest();
    const { totpURI, backupCodes, sealed, backups } = await enrollment(env, userId, email);
    const saved = await env.DB.prepare(`UPDATE sb_security SET pendingTotp=?,pendingBackups=?,pendingSession=?,pendingExpiry=?
      WHERE userId=? AND revision=? AND totp IS NULL`)
      .bind(sealed, backups, sessionId, Date.now() + freshWindow, userId, account.revision).run();
    if (!saved.meta.changes) invalid();
    return json({ totpURI, backupCodes });
  }
  const revision = crypto.randomUUID();
  if (path === "two-factor/verify-totp") {
    if (!account.pendingTotp || account.pendingSession !== sessionId || !account.pendingExpiry ||
        account.pendingExpiry <= Date.now() || !body.code) invalid();
    await limit(env, "setup", userId, 5, freshWindow);
    const counter = await matchingCounter(env, userId, account.pendingTotp, body.code);
    if (counter < 0) invalid();
    const write = env.DB.prepare(`UPDATE sb_security SET totp=pendingTotp,backups=pendingBackups,
      pendingTotp=NULL,pendingBackups=NULL,pendingSession=NULL,pendingExpiry=NULL,revision=?,lastCounter=?
      WHERE userId=? AND revision=? AND pendingTotp=? AND pendingExpiry>?`)
      .bind(revision, counter, userId, account.revision, account.pendingTotp, Date.now());
    await rotate(env, userId, revision, write, sessionId);
    return json({ success: true });
  }
  if (path === "two-factor/disable" && account.required) throw new HTTPError(403, "mfa_required");
  await factor(env, account, body.code);
  if (path === "two-factor/generate-backup-codes") {
    const { backupCodes, backups } = await recoveryCodes(env, userId);
    const write = env.DB.prepare("UPDATE sb_security SET backups=?,revision=? WHERE userId=? AND revision=?")
      .bind(backups, revision, userId, account.revision);
    await rotate(env, userId, revision, write, sessionId);
    return json({ backupCodes });
  }
  if (path !== "two-factor/disable") badRequest();
  const write = env.DB.prepare(`UPDATE sb_security SET totp=NULL,backups=NULL,lastCounter=-1,revision=?
    WHERE userId=? AND revision=?`).bind(revision, userId, account.revision);
  await rotate(env, userId, revision, write, sessionId);
  return remember(req, json({ success: true }), env, userId, revision);
}

export async function handleSecurity(req: Request, env: Env, auth: ControlPlaneAuth, ctx: ExecutionContext) {
  const pathname = new URL(req.url).pathname;
  if (!pathname.startsWith("/api/auth/")) return null;
  const path = pathname.slice("/api/auth/".length);
  if (path === "trusted-devices" && (req.method === "GET" || req.method === "POST")) {
    const session = await requireSecureSession(req, env, auth);
    if (!session) throw new HTTPError(403, "reauthenticate");
    return trustedDevices(req, env, session.user.id);
  }
  if (path === "security" && req.method === "GET") {
    const session = await current(req, auth);
    if (!session) throw new HTTPError(401, "unauthorized");
    const account = await security(env, session.user.email);
    return json({ hasPassword: !!account, twoFactorEnabled: !!account?.totp, twoFactorRequired: !!account?.required });
  }
  if (req.method !== "POST" || !paths.has(path)) return null;
  const result = requestSchema.safeParse(await readBoundedJSON(req));
  if (!result.success) badRequest();
  const body = result.data;
  const { email, otp, password, code, challengeId } = body;
  await limit(env, "ip", req.headers.get("cf-connecting-ip") || "local", 30);
  ctx.waitUntil(cleanup(env));
  switch (path) {
    case "email-otp/send-verification-otp":
    case "email-otp/request-password-reset": {
      if (!email) badRequest();
      const account = await security(env, email);
      const reset = path === "email-otp/request-password-reset";
      await challenge(env, ctx, reset ? "reset" : "signup", email, account?.revision ?? null, reset === !!account);
      return json({ success: true });
    }
    case "sign-in/email-otp":
      return signup(req, env, auth, body);
    case "sign-in/email": {
      if (!email) badRequest();
      const account = await passwordMatches(env, email, await security(env, email), password);
      if (!account.totp && await trusted(req, env, account.userId, account.revision)) return login(req, env, auth, account.userId, account.revision);
      const kind = account.totp ? "totp" : "email-otp";
      const id = await challenge(env, ctx, kind, email, account.revision);
      return json({ challenge: kind, challengeId: id });
    }
    case "two-factor/verify": {
      if (!challengeId || !code) badRequest();
      const row = await attempt(env, { challengeId }, code);
      const account = await security(env, row.email);
      if (!account || row.revision !== account.revision || !!account.totp !== (row.purpose === "totp")) invalid();
      if (account.totp) await factor(env, account, code);
      await consume(env, row);
      return login(req, env, auth, account.userId, account.revision, !account.totp);
    }
    case "email-otp/reset-password": {
      if (!email || !otp || !password) badRequest();
      validatePassword(password, email);
      const row = await attempt(env, { purpose: "reset", email }, otp);
      const account = await security(env, email);
      if (!account || row.revision !== account.revision) invalid();
      await checkBreach(env, password);
      if (account.totp) await factor(env, account, code);
      await consume(env, row);
      return reset(req, env, account, password, true);
    }
    default:
      return settings(req, env, auth, path, body);
  }
}
