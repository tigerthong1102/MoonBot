import { copyEditor, publishedCopy } from "./referral-copy";
import editorLabels from "./referral-editor.json";
import { directory, pageSize } from "./referral-directory";
import teamText from "./referral-team.json";
import { manageKey, manageStaff, referralAccess, referralTotals, member, type Access } from "./referral-access";
import { Buffer } from "node:buffer";
import titles from "./referral-titles.json";
import { invitationQR } from "./invite-qr";
import { referralAmounts } from "../../shared/friend-invites/currency.mjs";
import { friendLink, inviteEdition } from "../../shared/friend-invite";
import type { ControlPlaneAuth } from "../control-plane/src/auth";
import { errorResponse, json, readBoundedJSON } from "../control-plane/src/http";
import { limit } from "./challenge";
import { maskedMailbox, productionIssuer, referralProfile, type InviteEnv } from "./referrals";
import copy from "../../shared/friend-invites/referral-dashboard.json";

const valid = (s: unknown): s is string => typeof s === "string" && /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(s);
const plans = new Set(["free", "starter", "plus", "pro", "super", "max", "ultra"]);
const commissions = new Set(["approved", "settled", "held", "noCommission", "unavailable"]);

type Member = { masked:string|null; joined:number; member:string };
type Plan = {plan:string; commission:string; amountCents:number};
type Rewards = {earnedCents:number; balanceCents:number; minimumCents:number};
const money = (value:number) => Number.isSafeInteger(value) && value >= 0;

type Leader = {rank:number; alias:string; mine:boolean; cents:number; source:string};

async function billingRequest(env: InviteEnv, body: object) {
  const { STARTUPBOT_FRIEND_REPORT_ORIGIN:origin, STARTUPBOT_FRIEND_REPORT_KEY:key } = env;
  if (!origin || !/^https:\/\/[a-z0-9-]+\.startupbot\.ai$/.test(origin) || !key || key.length < 32) return null;
  try {
    const response = await fetch(origin + "/internal/friend-report", {
      method:"POST", redirect:"manual", signal:AbortSignal.timeout(4000),
      headers:{"content-type":"application/json","x-startupbot-friend-report":key},
      body:JSON.stringify(body),
    });
    return response.ok ? response : null;
  } catch { return null; }
}

async function ranking(env: InviteEnv, code: string, tag: string, ownerView=false, identify=false, codes=false) {
  try {
    const showCodes = ownerView && codes;
    const active: Leader[] = [];
    const names = new Map<string,string|null>();
    let after: {source:string;cents:number}|undefined;
    const seen = new Set<string>();
    for (let page=0; active.length<10; page++) {
      if (page>=10) return null;
      const response = await billingRequest(env, {action:"ownerLeaders", code, candidates:true, after});
      const rows = (await response?.json<{leaders: Leader[]}>())?.leaders;
      if (!Array.isArray(rows) || rows.length>50) return null;
      if (!rows.length) break;
      for (const [i,row] of rows.entries()) {
        if (!valid(row.source) || seen.has(row.source) || !money(row.cents) || !row.cents ||
            (after && row.cents>after.cents) || (i && row.cents>rows[i-1].cents) ||
            row.rank !== (i && row.cents===rows[i-1].cents ? rows[i-1].rank : i+1) ||
            typeof row.mine !== "boolean" || typeof row.alias !== "string" || !/^[A-F0-9]{8}$/.test(row.alias)) return null;
        seen.add(row.source);
      }
      const result = await env.DB.prepare(`SELECT c.code,CASE WHEN ? THEN u.email END AS email FROM sb_friend_codes c
        JOIN "user" u ON u.id=c.owner WHERE c.code IN (${rows.map(()=>"?").join(",")})`)
        .bind(Number(showCodes),...rows.map(row=>row.source)).all<{code:string;email:string|null}>();
      for (const row of result.results) names.set(row.code,row.email);
      active.push(...rows.filter(row=>names.has(row.source)).slice(0,10-active.length));
      if (rows.length<50) break;
      const last=rows[rows.length-1];
      after={source:last.source,cents:last.cents};
    }
    if (active.filter(row=>row.mine).length>1) return null;
    const amounts = referralAmounts(tag,active.map(row=>row.cents));
    let rank=0;
    const ranked=active.map((row,i)=>{
      if (!i || row.cents!==active[i-1].cents) rank=i+1;
      return {...row,rank,amount:amounts[row.cents]};
    });
    if (showCodes) return ranked.map(({rank,source,amount})=>{
      const email=names.get(source);
      if (!email) throw Error("Missing referral owner");
      return {rank,source,email:identify ? email : maskedMailbox(email),amount};
    });
    return ranked.map(({rank,alias,mine,amount})=>({rank,alias:alias.slice(-4),mine,amount}));
  } catch { return null; }
}

async function billing(env: InviteEnv, code: string, members: string[]) {
  try {
    const response = await billingRequest(env,{ code, members });
    if (!response) return null;
    const data = await response.json<{paid:number; rows:Plan[]; rewards:Rewards; enrolling?:boolean}>();
    const rewards = data.rewards;
    if (!rewards || !money(rewards.earnedCents) || !money(rewards.balanceCents) ||
        !money(rewards.minimumCents) || rewards.balanceCents > rewards.earnedCents) return null;
    if (!Number.isSafeInteger(data.paid) || data.paid < 0 || !Array.isArray(data.rows) ||
        data.rows.length !== members.length ||
        data.rows.some(row => !plans.has(row.plan) || !commissions.has(row.commission) || !money(row.amountCents) ||
          (["approved","settled"].includes(row.commission) !== (row.amountCents>0)))) return null;
    const {earnedCents, balanceCents, minimumCents} = rewards;
    return { enrolling:data.enrolling===true, paid:data.paid, rows:data.rows, rewards:{earnedCents, balanceCents, minimumCents} };
  } catch { return null; }
}

export async function referralDashboard(req: Request, env: InviteEnv, auth: ControlPlaneAuth) {
  if (req.headers.get("origin") !== env.BETTER_AUTH_URL || req.headers.get("x-startupbot-web") !== "1" ||
      req.headers.has("authorization")) return errorResponse(403,"origin_denied");
  const raw = await readBoundedJSON(req, 1024);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return errorResponse(400,"invalid_request");
  const body = raw as Record<string,unknown>;
  if (body.action === "visit") {
    if (!valid(body.code)) return errorResponse(400,"invalid_request");
    await limit(env,"friend-visits",req.headers.get("cf-connecting-ip") ?? "local",60);
    await env.DB.prepare(`INSERT INTO sb_friend_activity(code,visits)
      SELECT code,1 FROM sb_friend_codes WHERE code=? AND owner IS NOT NULL
      ON CONFLICT(code) DO UPDATE SET visits=visits+1`).bind(body.code).run();
    return json({ok:true});
  }
  const session = await auth.api.getSession({ headers:req.headers,query:{disableCookieCache:true,disableRefresh:true} });
  if (!session?.user.emailVerified || session.session.expiresAt.getTime()<=Date.now()) return errorResponse(401,"unauthorized");
  return personalReport(env,body,session);
}

export function personalReport(env:InviteEnv,body:Record<string,unknown>,session:DashboardSession) {
  // The public issuer never resolves a staff role, even for the pinned owner.
  if (body.code!==undefined || body.search!==undefined ||
      typeof body.action!=="string" || !["report","leaders","notify","card"].includes(body.action)) return errorResponse(403,"forbidden");
  return report(env,body,session,member);
}

export type DashboardSession={
  user:{id:string;email:string;emailVerified:boolean};
  session:{id:string;createdAt:Date;expiresAt:Date};
};

export async function staffReport(env:InviteEnv, body:Record<string,unknown>, session:DashboardSession|null, grant?:string) {
  if (!session?.user.emailVerified || !(session.session.expiresAt.getTime()>Date.now()))
    return errorResponse(401,"unauthorized");
  const age=Date.now()-session.session.createdAt.getTime();
  if (!(age>=0 && age<600000)) return errorResponse(403,"forbidden");
  const access=await referralAccess(env,session.user);
  if (access.role==="member" || (grant && (access.grantId ?? access.role)!==grant)) return errorResponse(403,"forbidden");
  return report(env,body,session,access);
}

async function report(env:InviteEnv, body:Record<string,unknown>, session:DashboardSession, access:Access) {
  const owner = session.user.id;
  if (body.account !== owner) return errorResponse(409,"account_changed");
  await limit(env,"friend-dashboard",owner,60);
  const {code:own} = await referralProfile(env,owner);
  const {role,permissions}=access;
  const principal=env.STARTUPBOT_REFERRAL_ADMIN_ID;
  const admin=role==="owner" || role==="admin";
  const denied=()=>owner===env.STARTUPBOT_REFERRAL_ADMIN_ID
    ? errorResponse(403,"reauth_required") : errorResponse(403,"forbidden");
  if (body.code!==undefined && !permissions.includes("details")) return errorResponse(403,"forbidden");
  if (body.action==="editCopy" || body.action==="publishCopy") {
    if (role!=="owner" || owner!==principal) return errorResponse(403,"forbidden");
    return copyEditor(env.DB,owner,body);
  }
  if (body.action==="team" || body.action==="grant" || body.action==="remove") {
    if (!permissions.includes("teamGrant") || !principal) return denied();
    return manageStaff(env.DB,principal,body,access);
  }
  if (body.action==="key" || body.action==="issueKey" || body.action==="revokeKey") {
    if (!permissions.includes("apiGrant") || !principal || body.scope!=="aggregate") return denied();
    return manageKey(env,principal,access,body);
  }
  if (body.search!==undefined) {
    if (!permissions.includes("directory") || body.action!=="directory") return denied();
    if (typeof body.search!=="string" || body.search.length>254 || /\p{Cc}/u.test(body.search))
      return errorResponse(400,"invalid_request");
  }
  const offset = body.offset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset<0) return errorResponse(400,"invalid_request");
  const {id,dir,strings,tag} = inviteEdition(body.lang);
  const privilegedMs=Math.max(0,session.session.createdAt.getTime()+600000-Date.now());
  const edition = {dir,tag,...(role!=="member" && {privilegedMs,permissions}),labels:{...copy[id as keyof typeof copy],copy:strings.copy,copied:strings.copied,copyFailed:strings.copyFailed,
    ...(role!=="member" && {staff:teamText[id as keyof typeof teamText] ?? teamText.en,close:strings.close})}};
  if (body.action==="directory") {
    if (role==="mod") return json({...edition,totals:await referralTotals(env.DB),rows:[],role});
    if (!admin) return errorResponse(403,"forbidden");
    return directory(env.DB,offset,role,{...edition,
      ...(role==="owner" && !offset && {editor:editorLabels[id as keyof typeof editorLabels]}),
      ranking:permissions.includes("commissions") && !!(env.STARTUPBOT_FRIEND_REPORT_KEY && env.STARTUPBOT_FRIEND_REPORT_ORIGIN),
    },permissions,typeof body.search==="string" ? body.search.trim().toLowerCase() : "");
  }
  const link = env.BETTER_AUTH_URL===productionIssuer ? friendLink(own)
    : env.BETTER_AUTH_URL + "/account#ref=" + own + "&lang=" + id;
  if (body.action==="ownerLeaders") {
    if (!permissions.includes("commissions") || body.code!==undefined) return denied();
    return json({leaders:await ranking(env,own,tag,true,permissions.includes("emails"),permissions.includes("directory"))});
  }
  if (body.action==="leaders" && body.code===undefined) {
    return json({leaders:await ranking(env,own,tag)});
  }
  if (body.action==="card" && body.code===undefined) {
    const report = body.results===true ? await billing(env,own,[]) : null;
    const cents = report?.rewards.earnedCents;
    if (body.results===true && !cents) return errorResponse(409,"commission_unavailable");
    const amount = cents ? referralAmounts(tag,[cents])[cents] : null;
    const custom = await publishedCopy(env.DB,id);
    const card = {link, amount, qr:Buffer.from(invitationQR(link)).toString("base64")};
    return amount ? json({...card,shareCopy:custom.shareCopy ?? edition.labels.shareCopy})
      : json({...card,slogan:custom.slogan ?? titles[id as keyof typeof titles]});
  }
  if (body.action==="notify" && typeof body.enabled==="boolean" && body.code===undefined) {
    await env.DB.prepare(`INSERT INTO sb_friend_activity(code,language,notices) VALUES(?,?,?)
      ON CONFLICT(code) DO UPDATE SET language=excluded.language,notices=excluded.notices`)
      .bind(own,id,Number(body.enabled)).run();
    return json({ok:true});
  }
  const code = body.code ?? own;
  if (body.action!=="report" || !valid(code)) return errorResponse(400,"invalid_request");
  if (body.code===undefined && !offset) {
    await env.DB.prepare(`INSERT INTO sb_friend_activity(code,language) VALUES(?,?)
      ON CONFLICT(code) DO UPDATE SET language=excluded.language WHERE language IS NOT excluded.language`).bind(own,id).run();
  }
  const stats = await env.DB.prepare(`SELECT coalesce(a.visits,0) visits, coalesce(a.notices,1) notices,
    (SELECT count(*) FROM sb_friend_joins WHERE code=c.code) joins
    FROM sb_friend_codes c LEFT JOIN sb_friend_activity a ON a.code=c.code
    WHERE c.code=? AND c.owner IS NOT NULL`).bind(code).first<{joins:number; visits:number; notices:number}>();
  if (!stats) return errorResponse(404,"not_found");
  const page = await env.DB.prepare(`SELECT j.masked, j.joined, c.code AS member FROM sb_friend_joins j
    JOIN sb_friend_codes c ON c.owner=j.buyer WHERE j.code=? ORDER BY j.joined DESC,j.rowid DESC LIMIT ? OFFSET ?`)
    .bind(code,pageSize+1,offset).all<Member>();
  const members = page.results.slice(0,pageSize);
  const report = await billing(env, code, members.map(r=>r.member));
  const showMoney=body.code===undefined || permissions.includes("commissions");
  const rows = members.map(({masked,joined},i) => ({
    amountCents:showMoney ? report?.rows[i]?.amountCents ?? null : null,
    masked:masked || "•••", joined, plan:report?.rows[i]?.plan ?? null, commission:showMoney ? report?.rows[i]?.commission ?? null : null,
  }));
  const rewards = showMoney ? report?.rewards ?? null : null;
  const amounts = referralAmounts(tag, [...rows.map(r=>r.amountCents), ...Object.values(rewards ?? {})]);
  const custom = await publishedCopy(env.DB,id);
  const slogan = custom.slogan ?? titles[id as keyof typeof titles];
  if (custom.dashboard) edition.labels.dashboard = custom.dashboard;
  if (custom.shareCopy) edition.labels.shareCopy = custom.shareCopy;
  return json({ rows, more:page.results.length>pageSize, admin, role, ...edition, rewards, amounts,
    totals:{joins:stats.joins,visits:stats.visits,paid:stats.joins ? report?.paid ?? null : 0},
    ...(body.code===undefined && {link,notify:!!stats.notices,enrolling:report?.enrolling===true,
      ranking:!!(env.STARTUPBOT_FRIEND_REPORT_KEY && env.STARTUPBOT_FRIEND_REPORT_ORIGIN),invite:{
      close:strings.close, title:slogan, intro:slogan, shareFailed:strings.shareFailed,
      email:strings.email,send:strings.send,sending:strings.sending,invalid:strings.invalid,
      accepted:strings.accepted,self:strings.self,failed:strings.failed,limit:strings.limit,signedOut:strings.signedOut,
    }}),
  });
}
