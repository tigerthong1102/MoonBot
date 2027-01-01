import regions from "../../shared/browser-regions.json";
import { constantTimeEqual, digest } from "../control-plane/src/standalone-crypto";

export const productionIssuer: string = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev";
export type InviteEnv = Env & {
  STARTUPBOT_REFERRAL_SERVICE_KEY?: string;
  STARTUPBOT_INVITE_GATEWAY_KEY?: string;
  STARTUPBOT_REFERRAL_ADMIN_ID?: string;
  STARTUPBOT_REFERRAL_AGENT_GATE?: string;
  STARTUPBOT_FRIEND_REPORT_KEY?: string;
  STARTUPBOT_FRIEND_REPORT_ORIGIN?: string;
};

export function serviceKey(expected: string | undefined, received: string | null) {
  return !!expected && expected.length >= 32 && !!received && constantTimeEqual(expected, received);
}

const day = 86_400_000;
const codePattern = /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/;

export function mailbox(email: string) {
  const normalized = email.trim().toLowerCase();
  const [name, host] = normalized.split("@");
  return host === "gmail.com" || host === "googlemail.com"
    ? name.split("+")[0].replaceAll(".", "") + "@gmail.com" : normalized;
}

export function maskedMailbox(email: string) {
  const [local, domain] = email.toLowerCase().split("@");
  const name = local.split("+")[0];
  if (!domain || !/^[a-z0-9.-]+$/.test(domain)) return "•••";
  const suffix = name.length >= 5 ? name.slice(-2).replace(/[^a-z0-9]/g, "") : "";
  return "•••" + suffix + "@" + domain;
}

export async function referralProfile(env: Env, owner: string) {
  const row = await env.DB.prepare(`SELECT c.code, j.code AS invitedBy, j.joined, j.review,
      inviter.owner AS inviterOwner
    FROM sb_friend_codes c LEFT JOIN sb_friend_joins j ON j.buyer=c.owner
    LEFT JOIN sb_friend_codes inviter ON inviter.code=j.code
    WHERE c.owner=?`).bind(owner).first<{code:string; invitedBy:string|null; joined:number|null; review:number|null; inviterOwner:string|null}>();
  if (!row) throw Error("Missing referral profile");
  return { code: row.code, invitedBy: row.invitedBy, joined: row.joined, review: !!row.review,
    ...(row.inviterOwner ? { inviterOwner:row.inviterOwner } : row.invitedBy ? { inviterRetired:true } : {}) };
}

// Bind both steps to a single OTP challenge. A forwarded OTP request cannot silently
// attach a referrer when a different client completes registration.
export async function inviteBinding(env: Env, ref?: string) {
  return ref && codePattern.test(ref) ? digest(env, "friend-signup", ref) : null;
}

export async function joinWrites(env: Env, req: Request, userId: string, email: string,
  ref: string | undefined, revision: string | null) {
  if (!ref || !revision || revision !== await inviteBinding(env, ref)) return [];
  const inviter = await env.DB.prepare(`SELECT u.email FROM sb_friend_codes c JOIN "user" u ON u.id=c.owner
    WHERE c.code=? AND u.emailVerified=1`).bind(ref).first<{email:string}>();
  if (!inviter || mailbox(inviter.email) === mailbox(email)) return [];
  const now = Date.now();
  const detected = req.cf?.country;
  const country = typeof detected==="string" && regions.includes(detected) ? detected : null;
  const ip = req.headers.get("cf-connecting-ip");
  const network = ip ? await digest(env, "friend-network", ip) : null;
  const recipient = await digest(env, "friend-recipient", mailbox(email));
  const key = await digest(env, "friend-claim", mailbox(email));
  return [
    env.DB.prepare(`INSERT INTO sb_friend_joins(buyer,code,joined,matchedMail,network,review,masked,country)
      SELECT ?1,c.code,?2,
        EXISTS(SELECT 1 FROM sb_friend_mail m WHERE m.code=c.code AND m.recipient=?3 AND m.accepted>=?4),
        ?5, CASE WHEN
          EXISTS(SELECT 1 FROM sb_friend_joins WHERE network=?5 AND joined>=?6 LIMIT 1 OFFSET 2)
          OR EXISTS(SELECT 1 FROM sb_friend_joins WHERE code=c.code AND joined>=?6 LIMIT 1 OFFSET 9)
          THEN 1 ELSE 0 END, ?11, ?12
      FROM sb_friend_codes c JOIN "user" u ON u.id=c.owner
      WHERE c.code=?7 AND u.id<>?1 AND u.emailVerified=1 AND u.email=?8
      AND NOT EXISTS(SELECT 1 FROM "user" other WHERE other.id<>?1 AND other.emailVerified=1 AND
        (CASE WHEN lower(substr(other.email,instr(other.email,'@')+1)) IN ('gmail.com','googlemail.com')
         THEN replace(lower(substr(other.email,1,min(instr(other.email||'+','+'),instr(other.email,'@'))-1)),'.','')||'@gmail.com'
         ELSE lower(other.email) END)=?10)
      AND NOT EXISTS(SELECT 1 FROM sb_friend_claims WHERE mailbox=?9 AND (buyer IS NOT NULL OR expires>?2))`)
      .bind(userId, now, recipient, now - 30 * day, network, now - 3_600_000, ref, inviter.email, key, mailbox(email), maskedMailbox(email), country),
    env.DB.prepare(`INSERT OR REPLACE INTO sb_friend_claims(mailbox,buyer)
      SELECT ?,? FROM sb_friend_joins WHERE buyer=?`).bind(key, userId, userId),
  ];
}

export async function expireReferrals(db: D1Database) {
  const now = Date.now();
  await db.batch([
    db.prepare("UPDATE sb_friend_mail SET recipient=NULL WHERE recipient IS NOT NULL AND accepted<?").bind(now - 30 * day),
    db.prepare("UPDATE sb_friend_joins SET network=NULL WHERE network IS NOT NULL AND joined<?").bind(now - day),
    db.prepare("DELETE FROM sb_friend_claims WHERE expires<=?").bind(now),
  ]);
}
