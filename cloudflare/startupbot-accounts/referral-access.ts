import dependencies from "./referral-permissions.json";
import { errorResponse, json } from "../control-plane/src/http";
import { digest, generateRandomString } from "../control-plane/src/standalone-crypto";
import { limit } from "./challenge";
import type { InviteEnv } from "./referrals";

export type Permission=keyof typeof dependencies;
export type Access={role:"owner"|"admin"|"mod"|"member";permissions:Permission[];grantId?:string};
export const member:Access={role:"member",permissions:[]};
const full=Object.keys(dependencies) as Permission[];

function allowed(value:unknown, role:string):value is Permission[] {
  if (!Array.isArray(value) || value.length<1 || value.length>full.length || new Set(value).size!==value.length) return false;
  if (role==="mod") return value.length===1 && value[0]==="totals";
  return role==="admin" && value.every((key:Permission)=>full.includes(key) &&
    dependencies[key].every(required=>value.includes(required)));
}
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
  if (!principal || !company.test(user.email) || !(age>=0 && age<600000)) return member;
  if (await env.DB.prepare("SELECT 1 FROM sb_device_session WHERE sessionId=?").bind(session.id).first() ||
      await protectedStaff(env.DB,user.id)!==user.email) return member;
  if (user.id===principal) return {role:"owner",permissions:full};
  if (!await protectedStaff(env.DB,principal)) return member;
  const staff=await env.DB.prepare("SELECT role,permissions,grantId FROM sb_referral_staff WHERE principal=? AND member=?")
    .bind(principal,user.id).first<{role:"admin"|"mod";permissions:string;grantId:string}>();
  if (!staff) return member;
  const permissions:unknown=JSON.parse(staff.permissions);
  return allowed(permissions,staff.role) ? {role:staff.role,permissions,grantId:staff.grantId} : member;
}

// Scope changes replace the grant. Pin each write to the exact authorization
// checked for this request, even if the same person has since been re-added.
const authorized=`(?=1 OR EXISTS (SELECT 1 FROM sb_referral_staff
  WHERE principal=? AND grantId=? AND role='admin'))`;
const grantGuard=(principal:string,access:Access)=>[Number(access.role==="owner"),principal,access.grantId ?? null];

export async function manageStaff(db:D1Database, principal:string, body:Body, access:Access) {
  const guard=grantGuard(principal,access);
  if (body.action==="grant") {
    const email=typeof body.email==="string" ? body.email.toLowerCase().trim() : "";
    if (email.length>254 || !company.test(email) || (body.role!=="admin" && body.role!=="mod"))
      return errorResponse(400,"invalid_request");
    const permissions=body.permissions;
    if (!allowed(permissions,body.role)) return errorResponse(400,"invalid_request");
    if (!permissions.every(key=>access.permissions.includes(key))) return errorResponse(403,"forbidden");
    const member=await db.prepare(`SELECT u.id FROM "user" u JOIN sb_security s ON u.id=s.userId
      WHERE u.email=? COLLATE NOCASE AND u.emailVerified=1 AND s.totp IS NOT NULL AND u.id<>?`)
      .bind(email,principal).first<{id:string}>();
    if (!member) return errorResponse(409,"ineligible");
    const grants=await db.batch([
      db.prepare(`INSERT INTO sb_require_mfa(userId)
        SELECT id FROM "user" WHERE id=? AND email=? COLLATE NOCASE AND emailVerified=1 AND ${authorized}
        ON CONFLICT(userId) DO NOTHING`).bind(member.id,email,...guard),
      db.prepare(`INSERT INTO sb_referral_staff(principal,member,role,granted,grantId,permissions)
        SELECT ?,id,?,?,?,? FROM "user" WHERE id=? AND email=? COLLATE NOCASE AND emailVerified=1 AND ${authorized}
        ON CONFLICT(principal,member) DO NOTHING`)
        .bind(principal,body.role,Date.now(),crypto.randomUUID(),JSON.stringify(permissions),member.id,email,...guard),
    ]);
    if (!grants[1].meta.changes) return errorResponse(409,"ineligible");
  } else if (body.action==="remove") {
    if (typeof body.grantId!=="string") return errorResponse(400,"invalid_request");
    const removed=await db.prepare(`DELETE FROM sb_referral_staff
      WHERE principal=? AND grantId=? AND (role='mod' OR ?=1) AND ${authorized}`)
      .bind(principal,body.grantId,Number(access.role==="owner"),...guard).run();
    if (!removed.meta.changes) return errorResponse(403,"forbidden");
  }
  const staff=await db.prepare(`SELECT u.email, r.role, r.grantId, r.permissions FROM sb_referral_staff r
    JOIN "user" u ON r.member=u.id WHERE r.principal=? ORDER BY u.email`)
    .bind(principal).all<{email:string;role:string;grantId:string;permissions:string}>();
  return json({staff:staff.results.map(row=>({...row,permissions:JSON.parse(row.permissions)}))});
}

export async function manageKey(env:InviteEnv, principal:string, access:Access, body:Body) {
  const guard=grantGuard(principal,access);
  if (body.action==="revokeKey") {
    if (typeof body.keyId!=="string") return errorResponse(400,"invalid_request");
    const removed=await env.DB.prepare(`DELETE FROM sb_referral_keys WHERE principal=? AND keyId=? AND ${authorized}`)
      .bind(principal,body.keyId,...guard).run();
    if (!removed.meta.changes) return errorResponse(409,"key_changed");
    return json({active:false});
  }
  const now=Date.now();
  if (body.action==="issueKey") {
    // Permanent means no time limit. A delegated key still ends with the grant.
    const keyId=crypto.randomUUID();
    const key="sbr_"+generateRandomString(48,"a-z","A-Z","0-9");
    const expires=body.permanent===true ? null : now+month;
    const saved=await env.DB.prepare(`INSERT INTO sb_referral_keys(principal,keyId,fingerprint,created,expires,issuedByGrant)
      SELECT ?,?,?,?,?,? WHERE ${authorized} ON CONFLICT(principal) DO UPDATE SET keyId=excluded.keyId,
        issuedByGrant=excluded.issuedByGrant,fingerprint=excluded.fingerprint,
        created=excluded.created, expires=excluded.expires WHERE sb_referral_keys.expires<=?`)
      .bind(principal,keyId,await digest(env,"referral-api",key),now,expires,access.grantId ?? null,...guard,now).run();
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
