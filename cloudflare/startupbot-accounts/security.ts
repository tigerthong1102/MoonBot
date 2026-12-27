import { Buffer } from "node:buffer";
import { invitationQR as qrPNG } from "./invite-qr";
import { referralAccess } from "./referral-access";
import { pendingStaffLogin, staffContext, requestStaffCodes } from "./staff-verification";
import type { InviteEnv } from "./referrals";
import { notifyInviter } from "./referral-notices";
import { inviteBinding, joinWrites } from "./referrals";
import type { ControlPlaneAuth } from "../control-plane/src/auth";
import { HTTPError, json, readBoundedJSON } from "../control-plane/src/http";
import {
  authenticatorSetup, constantTimeEqual, digest, enrollment, generateRandomString, hashPassword,
  matchingCounter, recoveryCodes, verifyPassword, z,
} from "../control-plane/src/standalone-crypto";
import { type Challenge, attempt, challenge, cleanup, commit, consume, invalid, limit, releaseValidAttempt } from "./challenge";
import { checkMobileTurnstile } from "./mobile-turnstile";
import { deletionCode } from "./deletion-code";
import { issueSession } from "./session";
import { trusted, remember, trustedDevices } from "./trusted-devices";
import { type AccountEnv, checkBreach, validatePassword } from "./password";

const freshWindow = 10 * 60_000;
const paths = new Set([
  "mobile/send-code", "mobile/confirm", "mobile/password",
  "account-deletion/request-code", "account-deletion/verify-code",
  "email-otp/send-verification-otp", "sign-in/email-otp", "sign-in/email", "two-factor/verify",
  "email-otp/request-password-reset", "email-otp/reset-password", "set-password", "change-password",
  "two-factor/prepare", "two-factor/confirm",
  "two-factor/enable", "two-factor/verify-totp", "two-factor/disable", "two-factor/generate-backup-codes",
]);
export function isSecurityRoute(path: string, method: string): boolean {
  if (path === "/api/auth/trusted-devices") return method === "GET" || method === "POST";
  if (path === "/api/auth/security") return method === "GET";
  return method === "POST" && path.startsWith("/api/auth/") && paths.has(path.slice("/api/auth/".length));
}

const requestSchema = z.object({
  device: z.string().regex(/^[A-F0-9]{10}$/).optional(),
  secret: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()).optional(),
  name: z.string().trim().max(128).optional(),
  type: z.literal("sign-in").optional(),
  ref: z.string().max(64).optional(),
  otp: z.string().regex(/^\d{8}$/).optional(),
  code: z.string().trim().max(64).optional(),
  challengeId: z.string().length(40).optional(),
  saved: z.boolean().optional(),
  viewId: z.string().max(128).optional(),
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

export async function security(env: Env, email: string) {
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

export async function passwordMatches(env: Env, email: string, account: Security | null, password?: string) {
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

export async function prepareFactor(env: Env, account: Security, code?: string) {
  const { userId, revision, totp, backups } = account;
  if (!totp || !code) invalid();
  await limit(env, "factor", userId, 10, 5 * 60_000);
  if (/^\d{6}$/.test(code)) {
    const counter = await matchingCounter(env, userId, totp, code);
    if (counter < 0) invalid();
    return env.DB.prepare(`UPDATE sb_security SET lastCounter=?
      WHERE userId=? AND revision=? AND lastCounter<?`).bind(counter, userId, revision, counter);
  }
  if (!backups) invalid();
  const hashes: string[] = JSON.parse(backups);
  const candidate = await digest(env, "backup", userId, code);
  const rest = hashes.filter(hash => !constantTimeEqual(hash, candidate));
  if (rest.length === hashes.length) invalid();
  return env.DB.prepare(`UPDATE sb_security SET backups=?
    WHERE userId=? AND revision=? AND backups=?`).bind(JSON.stringify(rest), userId, revision, backups);
}

// A browser login is insufficient for staff access. Consume a new authenticator
// counter atomically with the console grant. Recovery codes never qualify.
export async function staffFactor(env:Env,user:{id:string;email:string},code:unknown,password?:string) {
  if (typeof code!=="string" || !/^\d{6}$/.test(code)) invalid();
  const account=await security(env,user.email);
  if (!account?.required || !account.totp || account.userId!==user.id) invalid();
  if (password!==undefined) await passwordMatches(env,user.email,account,password);
  return {consume:await prepareFactor(env,account,code),revision:account.revision};
}

async function rotate(env: Env, userId: string, writes: D1PreparedStatement[],
  options: { replacement?: { previous: string; next: string }; recovery?: boolean } = {}) {
  const { replacement, recovery } = options;
  await commit(env, writes, [
    ...(replacement ? [env.DB.prepare(`INSERT INTO sb_auth_guard SELECT 0
      WHERE (SELECT count(*) FROM session WHERE userId=? AND id IN (?,?)) <> 2`)
      .bind(userId, replacement.previous, replacement.next)] : []),
    env.DB.prepare("DELETE FROM session WHERE userId=? AND id<>?").bind(userId, replacement?.next ?? ""),
    env.DB.prepare("DELETE FROM mobile_schedule_sessions WHERE owner=?").bind(userId),
    env.DB.prepare("DELETE FROM sb_device WHERE approvedBy=?").bind(userId),
    env.DB.prepare("DELETE FROM sb_trusted_device WHERE userId=?").bind(userId),
    env.DB.prepare("DELETE FROM sb_password_failure WHERE userId=?").bind(userId),
    ...(recovery ? [env.DB.prepare("DELETE FROM sb_passkey WHERE userId=?").bind(userId)] : []),
  ]);
}

function credentials(env: Env, userId: string, hash: string, revision: string) {
  return env.DB.prepare("INSERT OR IGNORE INTO sb_security (userId,password,revision) VALUES (?,?,?)")
    .bind(userId, hash, revision);
}

// This flow can approve only the original short-lived chat grant. It never
// creates a full account session, a password, a trusted device or a plan.
async function mobileCode(req: Request, env: Env, ctx: ExecutionContext, body: Body, language: string, path: string) {
  const { email, device, secret, otp } = body;
  if (!email || !device || !secret) badRequest();
  const address = await digest(env, "device", email);
  const poll = await digest(env, "poll", secret);
  const match = "code=? AND email=? AND digest=? AND expires>? AND approvedBy IS NULL AND completedSession IS NULL";
  if (!await env.DB.prepare("SELECT 1 FROM sb_device WHERE " + match).bind(device, address, poll, Date.now()).first())
    return json({ error: "device_expired" }, 410);
  const account = await security(env, email);
  const ref = !account && path !== "mobile/password" ? body.ref : undefined;
  const invitation = await inviteBinding(env, ref);
  const binding = await digest(env, "mobile-proof", device, poll, account?.revision ?? invitation ?? "");
  if (path === "mobile/send-code") {
    await challenge(env, ctx, "mobile", email, binding, true, language);
    return json({ success: true });
  }
  const writes: D1PreparedStatement[] = [];
  if (path === "mobile/password") {
    await passwordMatches(env, email, account, body.password);
  } else {
    if (!otp) badRequest();
    const row = await attempt(env, { purpose: "mobile", email }, otp);
    if (row.revision !== binding) invalid();
    if (account?.totp && !body.code) await releaseValidAttempt(env, row);
    writes.push(consume(env, row));
  }
  if (account?.totp) {
    if (!body.code) return json({ challenge: "totp" });
    writes.push(await prepareFactor(env, account, body.code));
  }
  const existing = await env.DB.prepare("SELECT id,emailVerified FROM user WHERE email=?")
    .bind(email).first<{ id: string; emailVerified: number }>();
  if (existing && !existing.emailVerified) invalid();
  if (account && existing?.id !== account.userId) invalid();
  const userId = existing?.id ?? crypto.randomUUID();
  if (!existing) {
    const now = new Date().toISOString();
    writes.push(env.DB.prepare("INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,'',?,1,?,?)")
      .bind(userId, email, now, now));
  }
  // Enrollment, mandatory MFA, and account state can change between verification and commit.
  writes.push(env.DB.prepare(`UPDATE sb_device SET approvedBy=? WHERE ${match}
    AND EXISTS (SELECT 1 FROM user u LEFT JOIN sb_security a ON u.id=a.userId
      WHERE u.id=? AND u.email=? AND u.emailVerified=1 AND a.revision IS ?
        AND (a.totp IS NOT NULL OR NOT EXISTS (SELECT 1 FROM sb_require_mfa m WHERE m.userId=u.id)))`)
    .bind(userId, device, address, poll, Date.now(), userId, email, account?.revision ?? null));
  const referral = !existing && invitation ? await joinWrites(env, req, userId, email, ref, invitation) : [];
  await commit(env, writes, referral);
  if (referral.length) ctx.waitUntil(notifyInviter(env, userId));
  return json({ ok: true });
}

async function signup(req: Request, env: AccountEnv, auth: ControlPlaneAuth, body: Body, ctx: ExecutionContext) {
  const { email, password, otp } = body;
  if (!email || !otp || (req.headers.get("x-startupbot-web") === "1" && password === undefined)) badRequest();
  if (password !== undefined) validatePassword(password, email);
  const row = await attempt(env, { purpose: "signup", email }, otp);
  if (password) await checkBreach(env, password);
  if (await security(env, email)) invalid();
  const { internalAdapter } = await auth.$context;
  const existing = await internalAdapter.findUserByEmail(email);
  if (!existing && row.revision !== await inviteBinding(env, body.ref)) invalid();
  if (!existing && !password && env.STARTUPBOT_REQUIRE_PASSWORD === "on") throw new HTTPError(400, "password_required");
  if (existing && !existing.user.emailVerified) invalid();
  const userId = existing?.user.id ?? crypto.randomUUID();
  await releaseValidAttempt(env, row);
  const hash = password ? await hashPassword(password) : null;
  const revision = hash ? crypto.randomUUID() : null;
  const writes = [consume(env, row)];
  if (!existing) {
    const now = new Date().toISOString();
    writes.push(env.DB.prepare('INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)')
      .bind(userId, body.name ?? "", email, now, now));
  }
  if (hash && revision) writes.push(credentials(env, userId, hash, revision));
  if (existing && revision) await rotate(env, userId, writes);
  else await commit(env, writes, existing ? [] : await joinWrites(env, req, userId, email, body.ref, row.revision));
  if (!existing && body.ref) ctx.waitUntil(notifyInviter(env, userId));
  return login(req, env, auth, userId, revision, true);
}

async function reset(req: Request, env: Env, account: Security, password: string, code?: string,
  recovery?: Challenge) {
  const revision = crypto.randomUUID();
  const writes = account.totp ? [await prepareFactor(env, account, code)] : [];
  if (recovery) await releaseValidAttempt(env, recovery);
  const hash = await hashPassword(password);
  if (recovery) writes.push(consume(env, recovery));
  writes.push(env.DB.prepare(`UPDATE sb_security SET password=?, revision=?,
    pendingTotp=NULL, pendingBackups=NULL, pendingSession=NULL, pendingExpiry=NULL
    WHERE userId=? AND revision=?`).bind(hash, revision, account.userId, account.revision));
  await rotate(env, account.userId, writes, { recovery: !!recovery });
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
    const revision = crypto.randomUUID();
    await rotate(env, userId, [credentials(env, userId, await hashPassword(body.newPassword), revision)]);
    return login(req, env, auth, userId, revision, true);
  }
  if (!account || account.userId!==userId) invalid();
  const prepare=path==="two-factor/prepare";
  const confirm=path==="two-factor/confirm";
  if (prepare || confirm) {
    if (req.headers.get("origin")!==env.BETTER_AUTH_URL || req.headers.get("x-startupbot-web")!=="1" ||
        req.headers.has("authorization") || !req.headers.has("cookie")) throw new HTTPError(403,"origin_denied");
    if (account.totp || (confirm && body.saved!==true)) badRequest();
    if (prepare) {
      if (body.viewId!==await digest(env,"account-view",userId,sessionId))
        throw new HTTPError(409,"account_changed");
      await limit(env,"authenticator-qr",userId,8,freshWindow);
      const {totpURI,sealed}=await authenticatorSetup(env,userId,email);
      const challengeId=generateRandomString(40);
      const qr=Buffer.from(qrPNG(totpURI)).toString("base64");
      // A preview is not a password-verified enrollment. A distinct session
      // marker also makes it unusable by the legacy verify-totp endpoint.
      const saved=await env.DB.prepare(`UPDATE sb_security SET pendingTotp=?,pendingBackups=NULL,
        pendingSession=?,pendingExpiry=? WHERE userId=? AND revision=? AND totp IS NULL
        AND EXISTS(SELECT 1 FROM session WHERE id=? AND userId=?)`)
        .bind(sealed,"qr:"+sessionId+":"+challengeId,Date.now()+freshWindow,userId,account.revision,sessionId,userId).run();
      if (!saved.meta.changes) invalid();
      return json({challengeId,qr,secret:new URL(totpURI).searchParams.get("secret")});
    }
  }
  if (path !== "two-factor/verify-totp") {
    await passwordMatches(env, email, account, path === "change-password" ? body.currentPassword : body.password);
  }
  if (path === "change-password") {
    if (!body.newPassword) badRequest();
    validatePassword(body.newPassword, email);
    await checkBreach(env, body.newPassword);
    return reset(req, env, account, body.newPassword, body.code);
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
  // Persistent schedule proofs bind to the session ID. Reusing it would revive old proofs on regrant.
  function replaceSession(writes: D1PreparedStatement[], result: Record<string, unknown>) {
    return issueSession(req, auth, userId, result, async next => {
      if (req.headers.get("x-startupbot-web")==="1")
        result.viewId=await digest(env,"account-view",userId,next);
      await rotate(env, userId, writes, { replacement: { previous: sessionId, next } });
      return true;
    });
  }
  if (confirm || path === "two-factor/verify-totp") {
    const marker=confirm ? "qr:"+sessionId+":"+body.challengeId : sessionId;
    if (account.totp || !account.pendingTotp || account.pendingSession !== marker || !account.pendingExpiry ||
        account.pendingExpiry <= Date.now() || !body.code) invalid();
    await limit(env, "setup", userId, 5, freshWindow);
    const counter = await matchingCounter(env, userId, account.pendingTotp, body.code);
    if (counter < 0) invalid();
    const codes=confirm ? await recoveryCodes(env,userId) : null;
    const write = env.DB.prepare(`UPDATE sb_security SET totp=pendingTotp,backups=COALESCE(?,pendingBackups),
      pendingTotp=NULL,pendingBackups=NULL,pendingSession=NULL,pendingExpiry=NULL,revision=?,lastCounter=?
      WHERE userId=? AND revision=? AND totp IS NULL AND pendingTotp=? AND pendingSession=? AND pendingExpiry>?`)
      .bind(codes?.backups ?? null,revision,counter,userId,account.revision,account.pendingTotp,marker,Date.now());
    return replaceSession([write], codes ? {success:true,backupCodes:codes.backupCodes} : {success:true});
  }
  if (path === "two-factor/disable" && account.required) throw new HTTPError(403, "mfa_required");
  const factor = await prepareFactor(env, account, body.code);
  if (path === "two-factor/generate-backup-codes") {
    const { backupCodes, backups } = await recoveryCodes(env, userId);
    const write = env.DB.prepare("UPDATE sb_security SET backups=?,revision=? WHERE userId=? AND revision=?")
      .bind(backups, revision, userId, account.revision);
    return replaceSession([factor, write], { backupCodes });
  }
  if (path !== "two-factor/disable") badRequest();
  const write = env.DB.prepare(`UPDATE sb_security SET totp=NULL,backups=NULL,lastCounter=-1,revision=?
    WHERE userId=? AND revision=?`).bind(revision, userId, account.revision);
  const response = await replaceSession([factor, write], { success: true });
  return remember(req, response, env, userId, revision);
}

export async function handleSecurity(req: Request, env: InviteEnv, auth: ControlPlaneAuth, ctx: ExecutionContext) {
  const pathname = new URL(req.url).pathname;
  if (!isSecurityRoute(pathname, req.method)) return null;
  const path = pathname.slice("/api/auth/".length);
  if (path === "trusted-devices") {
    const session = await requireSecureSession(req, env, auth);
    if (!session) throw new HTTPError(403, "reauthenticate");
    return trustedDevices(req, env, session.user.id);
  }
  if (path === "security") {
    const session = await current(req, auth);
    if (!session) throw new HTTPError(401, "unauthorized");
    const account = await security(env, session.user.email);
    const staff=account?.required && req.headers.get("x-startupbot-web")==="1" && !req.headers.has("authorization")
      ? (await referralAccess(env,session.user)).role!=="member" : false;
    return json({ hasPassword: !!account, twoFactorEnabled: !!account?.totp, twoFactorRequired: !!account?.required,
      ...(req.headers.get("x-startupbot-web")==="1" && !req.headers.has("authorization") &&
        {viewId:await digest(env,"account-view",session.user.id,session.session.id)}),
      ...(staff && {referralStaff:true}) });
  }
  if (path.startsWith("account-deletion/")) {
    const session = await current(req, auth);
    if (!session) throw new HTTPError(401, "unauthorized");
    return deletionCode(req, env, ctx, session.user.id, session.user.email, session.session.id);
  }
  const language = req.headers.get("x-inbox-language") === "en" ? "en" : "vi";
  const result = requestSchema.safeParse(await readBoundedJSON(req));
  if (!result.success) badRequest();
  const body = result.data;
  const { email, otp, password, code, challengeId } = body;
  const browser=req.headers.get("x-startupbot-web")==="1" && req.headers.get("origin")===env.BETTER_AUTH_URL &&
    !req.headers.has("authorization");
  const source = req.headers.get("cf-connecting-ip") || "local";
  await limit(env, "ip", source, 30);
  ctx.waitUntil(cleanup(env));
  if (path === "mobile/send-code" || path === "mobile/password") await checkMobileTurnstile(req, env);
  if (path === "mobile/send-code") await limit(env, "signup-source", source, 30, 60 * 60_000);
  switch (path) {
    case "mobile/send-code":
    case "mobile/confirm":
    case "mobile/password":
      return mobileCode(req, env, ctx, body, language, path);
    case "email-otp/send-verification-otp":
    case "email-otp/request-password-reset": {
      if (!email) badRequest();
      const reset = path === "email-otp/request-password-reset";
      // Keep recovery available to other sources even during a flood of unknown addresses.
      await limit(env, reset ? "reset-source" : "signup-source", source, 30, 60 * 60_000);
      const account = await security(env, email);
      await challenge(env, ctx, reset ? "reset" : "signup", email,
        account?.revision ?? (reset ? null : await inviteBinding(env, body.ref)), reset === !!account, language);
      return json({ success: true });
    }
    case "sign-in/email-otp":
      return signup(req, env, auth, body, ctx);
    case "sign-in/email": {
      if (!email) badRequest();
      const account = await passwordMatches(env, email, await security(env, email), password);
      if (!account.totp && await trusted(req, env, account.userId, account.revision)) return login(req, env, auth, account.userId, account.revision);
      if (browser && account.required && account.totp) {
        const user={id:account.userId,email};
        const access=await referralAccess(env,user);
        if (access.role!=="member") return json(await requestStaffCodes(env,user,access,ctx,language,{revision:account.revision}));
      }
      const kind = account.totp ? "totp" : "email-otp";
      const id = await challenge(env, ctx, kind, email, account.revision, true, language);
      return json({ challenge: kind, challengeId: id });
    }
    case "two-factor/verify": {
      if (!challengeId || !code) badRequest();
      if (otp && browser) {
        const row=await attempt(env,{challengeId,scope:"staff"},otp);
        const account=await security(env,row.email);
        if (!account?.required || !account.totp) invalid();
        const user={id:account.userId,email:row.email};
        const access=await referralAccess(env,user);
        if (access.role==="member" || row.revision!==await staffContext(env,user.id,access,account.revision)) invalid();
        const factor=await staffFactor(env,user,code);
        if (factor.revision!==account.revision) invalid();
        return issueSession(req,auth,user.id,{staffVerified:true},async sessionId=>{
          await commit(env,[consume(env,row),factor.consume,
            await pendingStaffLogin(env,sessionId,user.id,access,factor.revision)]);
          return true;
        });
      }
      const row = await attempt(env, { challengeId }, code);
      const account = await security(env, row.email);
      if (!account || row.revision !== account.revision || !!account.totp !== (row.purpose === "totp")) invalid();
      const checks = account.totp ? [await prepareFactor(env, account, code)] : [];
      await commit(env, [...checks, consume(env, row)]);
      return login(req, env, auth, account.userId, account.revision, !account.totp);
    }
    case "email-otp/reset-password": {
      if (!email || !otp || !password) badRequest();
      validatePassword(password, email);
      const row = await attempt(env, { purpose: "reset", email }, otp);
      const account = await security(env, email);
      if (!account || row.revision !== account.revision) invalid();
      await checkBreach(env, password);
      return reset(req, env, account, password, code, row);
    }
    default:
      return settings(req, env, auth, path, body);
  }
}
