import { errorResponse, json } from "../control-plane/src/http";
import { digest, generateRandomString } from "../control-plane/src/standalone-crypto";
import { limit } from "./challenge";
import type { InviteEnv } from "./referrals";

export type Access = "owner" | "admin" | "mod" | "member";
type Body = Record<string,unknown>;
const company = /^[^@\s]+@startupbot\.ai$/i;
const month = 30*86400000;

async function protectedStaff(db:D1Database, id:string) {
  const row = await db.prepare(`SELECT u.email FROM sb_require_mfa m JOIN sb_security s ON s.userId=m.userId
    JOIN "user" u ON u.id=m.userId WHERE m.userId=? AND s.totp IS NOT NULL AND u.emailVerified=1`)
    .bind(id).first<{email:string}>();
  return row && company.test(row.email) ? row.email : null;
}

export async function referralAccess(env:InviteEnv, user:{id:string;email:string}, session:{id:string;createdAt:Date}):Promise<Access> {
  const principal=env.STARTUPBOT_REFERRAL_ADMIN_ID;
  const age=Date.now()-session.createdAt.getTime();
  if (!principal || !company.test(user.email) || !(age>=0 && age<600000)) return "member";
  if (await env.DB.prepare("SELECT 1 FROM sb_device_session WHERE sessionId=?").bind(session.id).first() ||
      await protectedStaff(env.DB,user.id)!==user.email) return "member";
  if (user.id===principal) return "owner";
  if (!await protectedStaff(env.DB,principal)) return "member";
  const staff=await env.DB.prepare("SELECT role FROM sb_referral_staff WHERE principal=? AND member=?")
    .bind(principal,user.id).first<{role:"admin"|"mod"}>();
  return staff?.role ?? "member";
}

export async function manageStaff(db:D1Database, principal:string, body:Body, isOwner:boolean) {
  if (body.action==="grant") {
    const email=typeof body.email==="string" ? body.email.toLowerCase().trim() : "";
    if (email.length>254 || !company.test(email) || (body.role!=="admin" && body.role!=="mod"))
      return errorResponse(400,"invalid_request");
    const member=await db.prepare(`SELECT u.id FROM "user" u JOIN sb_security s ON u.id=s.userId
      WHERE u.email=? COLLATE NOCASE AND u.emailVerified=1 AND s.totp IS NOT NULL AND u.id<>?`)
      .bind(email,principal).first<{id:string}>();
    if (!member) return errorResponse(409,"ineligible");
    const grants=await db.batch([
      db.prepare(`INSERT INTO sb_require_mfa(userId)
        SELECT id FROM "user" WHERE id=? AND email=? COLLATE NOCASE AND emailVerified=1
        ON CONFLICT(userId) DO NOTHING`).bind(member.id,email),
      db.prepare(`INSERT INTO sb_referral_staff(principal,member,role,granted,grantId)
        SELECT ?,id,?,?,? FROM "user" WHERE id=? AND email=? COLLATE NOCASE AND emailVerified=1
        ON CONFLICT(principal,member) DO NOTHING`)
        .bind(principal,body.role,Date.now(),crypto.randomUUID(),member.id,email),
    ]);
    if (!grants[1].meta.changes) return errorResponse(409,"ineligible");
  } else if (body.action==="remove") {
    if (typeof body.grantId!=="string") return errorResponse(400,"invalid_request");
    const removed=await db.prepare(`DELETE FROM sb_referral_staff
      WHERE principal=? AND grantId=? AND (role='mod' OR ?=1)`)
      .bind(principal,body.grantId,Number(isOwner)).run();
    if (!removed.meta.changes) return errorResponse(403,"forbidden");
  }
  const staff=await db.prepare(`SELECT u.email, r.role, r.grantId FROM sb_referral_staff r
    JOIN "user" u ON r.member=u.id WHERE r.principal=? ORDER BY u.email`)
    .bind(principal).all<{email:string;role:string;grantId:string}>();
  return json({staff:staff.results});
}

export async function manageKey(env:InviteEnv, principal:string, actor:string, body:Body) {
  if (body.action==="revokeKey") {
    if (typeof body.keyId!=="string") return errorResponse(400,"invalid_request");
    const removed=await env.DB.prepare("DELETE FROM sb_referral_keys WHERE principal=? AND keyId=?")
      .bind(principal,body.keyId).run();
    if (!removed.meta.changes) return errorResponse(409,"key_changed");
    return json({active:false});
  }
  const now=Date.now();
  if (body.action==="issueKey") {
    // Permanent means no time limit. A delegated key still ends with the grant.
    const grant=actor===principal ? null : await env.DB.prepare(`SELECT grantId FROM sb_referral_staff
      WHERE principal=? AND member=? AND role='admin'`).bind(principal,actor).first<{grantId:string}>();
    if (actor!==principal && !grant) return errorResponse(403,"forbidden");
    const keyId=crypto.randomUUID();
    const key="sbr_"+generateRandomString(48,"a-z","A-Z","0-9");
    const expires=body.permanent===true ? null : now+month;
    const saved=await env.DB.prepare(`INSERT INTO sb_referral_keys(principal,keyId,fingerprint,created,expires,issuedByGrant)
      VALUES(?,?,?,?,?,?) ON CONFLICT(principal) DO UPDATE SET keyId=excluded.keyId,
        issuedByGrant=excluded.issuedByGrant,fingerprint=excluded.fingerprint,
        created=excluded.created, expires=excluded.expires WHERE sb_referral_keys.expires<=?`)
      .bind(principal,keyId,await digest(env,"referral-api",key),now,expires,grant?.grantId ?? null,now).run();
    if (!saved.meta.changes) return errorResponse(409,"key_exists");
    return json({active:true,keyId,key,expires});
  }
  const info=await env.DB.prepare(`SELECT keyId,expires FROM sb_referral_keys WHERE principal=?
    AND (expires IS NULL OR expires>?)`).bind(principal,now).first<{keyId:string;expires:number|null}>();
  return json(info ? {active:true,keyId:info.keyId,expires:info.expires} : {active:false});
}

export function referralTotalsQuery(db:D1Database) {
  return db.prepare(`SELECT
    (SELECT coalesce(sum(visits),0) FROM sb_friend_activity) visits,
    (SELECT count(*) FROM sb_friend_joins j JOIN sb_friend_codes c ON j.code=c.code WHERE c.owner IS NOT NULL) joins,
    (SELECT count(*) FROM sb_friend_mail m JOIN sb_friend_codes c ON m.code=c.code WHERE c.owner IS NOT NULL) mail`);
}

export function referralTotals(db:D1Database) {
  return referralTotalsQuery(db).first<{visits:number; joins:number; mail:number}>();
}

export async function referralSummary(req:Request, env:InviteEnv) {
  const deny=()=>errorResponse(401,"unauthorized");
  if (new URL(req.url).search || req.headers.has("cookie") || req.headers.has("origin")) return deny();
  const key=/^Bearer (sbr_[A-Za-z0-9]{48})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const principal=env.STARTUPBOT_REFERRAL_ADMIN_ID;
  if (!key || !principal) return deny();
  const now=Date.now();
  const record=await env.DB.prepare(`SELECT 1 FROM sb_referral_keys WHERE principal=? AND fingerprint=?
    AND (expires IS NULL OR expires>?)`).bind(principal,await digest(env,"referral-api",key),now).first();
  if (!record || !await protectedStaff(env.DB,principal)) return deny();
  await limit(env,"referral-api",principal,12);
  return json({scope:"aggregate",asOf:new Date(now).toISOString(),totals:await referralTotals(env.DB)});
}
