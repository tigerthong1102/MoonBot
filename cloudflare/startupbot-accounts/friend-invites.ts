import { publishedCopy } from "./referral-copy";
import { preferLanguage } from "./referral-notices";
import { invitationQR } from "./invite-qr";
import { renderInvitation } from "../control-plane/src/invitation-template";
import referralText from "./referral-text.json";
import { mailbox, referralProfile, serviceKey, productionIssuer, type InviteEnv } from "./referrals";
import { friendAddress, friendLink, inviteEdition } from "../../shared/friend-invite";
import { accountSession, type ControlPlaneAuth } from "../control-plane/src/auth";
import { errorResponse, json, readBoundedBody, readBoundedJSON } from "../control-plane/src/http";
import { constantTimeEqual, digest } from "../control-plane/src/standalone-crypto";
import { limit } from "./challenge";

const hour = 60 * 60 * 1000;
const stopPath = "/friend-invites/stop";
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// The signup profile is self-asserted. Only a verified mailbox can identify the sender.
async function invitation(env: Env, sender: string, to: string, recipient: string, language: string, code: string) {
  const { id, dir, strings } = inviteEdition(language);
  const lang = id as keyof typeof referralText;
  const custom = await publishedCopy(env.DB,id);
  const subject = (custom.subject ?? strings.subject).replace("{sender}", () => dir === "rtl" ? "\u2068" + sender + "\u2069" : sender);
  const signature = await digest(env, "friend-stop", recipient);
  const fragment = new URLSearchParams({ recipient, signature });
  const unsubscribe = env.BETTER_AUTH_URL + stopPath + "?lang=" + lang + "#" + fragment;
  const open = env.BETTER_AUTH_URL === productionIssuer ? friendLink(code)
    : env.BETTER_AUTH_URL + "/account#ref=" + code + "&lang=" + lang;
  const { hint, join } = referralText[lang];
  return {
    ...renderInvitation({
      email: to, language: lang, subject, heading: subject, hint: custom.hint ?? hint, action: custom.join ?? join,
      open, signupQR: invitationQR(open),
      stop: strings.stop, unsubscribe,
    }),
    replyTo: sender, from: { email: env.EMAIL_FROM, name: "StartupBot" },
  };
}

const sharedCapacity = 30;
const deliveryCeiling = 50;

async function reserveDelivery(env: Env, owner: string) {
  const [provider, principal] = await Promise.all([
    digest(env, "limit", "friend-global", "daily"),
    digest(env, "limit", "friend-dispatch", owner),
  ]);
  const now = Date.now();
  const reservation = await env.DB.prepare(`WITH capacity AS MATERIALIZED (
      SELECT attempts, expires FROM sb_auth_limit WHERE bucket=?1 AND expires>?3
    ), slots(bucket) AS (VALUES (?1), (?2))
    INSERT INTO sb_auth_limit (bucket, attempts, expires)
      SELECT bucket, 1, coalesce((SELECT expires FROM capacity), ?4) FROM slots
      WHERE NOT EXISTS (
        SELECT 1 FROM capacity c WHERE c.attempts>=?6 OR (c.attempts>=?5 AND EXISTS (
          SELECT 1 FROM sb_auth_limit s WHERE s.bucket=?2 AND s.expires=c.expires
        ))
      )
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN expires=excluded.expires THEN attempts+1 ELSE 1 END,
      expires=excluded.expires`)
    .bind(provider, principal, now, now + 24 * hour, sharedCapacity, deliveryCeiling).run();
  return reservation.meta.changes === 2;
}

export async function inviteFriend(req: Request, env: InviteEnv, auth: ControlPlaneAuth, ctx: ExecutionContext, profileOnly = false) {
  if (req.headers.get("origin") !== env.BETTER_AUTH_URL) return errorResponse(403, "origin_denied");
  const session = req.headers.has("authorization")
    ? await accountSession(req, auth)
    : await auth.api.getSession({ headers: req.headers, query: { disableCookieCache: true, disableRefresh: true } });
  if (!session?.user.emailVerified || session.session.expiresAt.getTime() <= Date.now()) return errorResponse(401, "unauthorized");
  const sender = friendAddress(session.user.email);
  const body = await readBoundedJSON(req, 1024);
  if (profileOnly) {
    if (env.BETTER_AUTH_URL !== productionIssuer) return errorResponse(503, "invite_unavailable");
    if (!sender || !body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => k !== "locale"))
      return errorResponse(400, "invalid_request");
    const { code } = await referralProfile(env, session.user.id);
    const locale = (body as {locale?:unknown}).locale;
    if (locale !== undefined) {
      if (typeof locale !== "string" || inviteEdition(locale).id !== locale) return errorResponse(400,"invalid_request");
      await preferLanguage(env.DB, code, locale, true);
    }
    const title = typeof locale === "string" ? (await publishedCopy(env.DB,locale)).title : undefined;
    return json(title ? { sender, code, title } : { sender, code });
  }
  return sendVerifiedInvite(req,env,ctx,session.user,body);
}

export async function sendVerifiedInvite(req:Request,env:InviteEnv,ctx:ExecutionContext,
  user:{id:string;email:string},body:unknown) {
  const sender=friendAddress(user.email);
  if (!body || typeof body !== "object" || Array.isArray(body) || !("sender" in body) || !("email" in body) || !("lang" in body) ||
      Object.keys(body).some(k => !["email", "sender", "lang"].includes(k))) return errorResponse(400, "invalid_request");
  if (!sender || body.sender !== sender) return errorResponse(401, "unauthorized");
  const email = friendAddress(body.email);
  if (!email || mailbox(email) === mailbox(sender) || typeof body.lang !== "string") return errorResponse(400, "invalid_request");
  const lang = inviteEdition(body.lang).id;
  await limit(env, "friend-sender", user.id, 5, 24 * hour);
  const peer = req.headers.get("x-startupbot-invite-peer");
  const gateway = peer && /^[a-f0-9]{64}$/.test(peer) &&
    serviceKey(env.STARTUPBOT_INVITE_GATEWAY_KEY, req.headers.get("x-startupbot-invite-gateway"));
  await limit(env, "friend-ip", gateway ? "mobile:" + peer : req.headers.get("cf-connecting-ip") ?? "local", 20, hour);
  const recipient = await digest(env, "friend-recipient", mailbox(email));
  await limit(env, "friend-recipient", recipient, 1, 24 * hour);
  // A private opt-out must not disclose a recipient's preference to the sender.
  ctx.waitUntil((async () => {
    try {
      if (await env.DB.prepare("SELECT 1 FROM sb_friend_invite_stops WHERE recipient=?").bind(recipient).first()) return;
      const { code } = await referralProfile(env, user.id);
      await preferLanguage(env.DB, code, inviteEdition(req.headers.get("x-inbox-language") ?? lang).id);
      const message = await invitation(env, sender, email, recipient, lang, code);
      if (!await reserveDelivery(env, user.id)) {
        console.warn("friend_invite_capacity_reached");
        return;
      }
      await env.EMAIL.send(message);
      await env.DB.prepare("INSERT INTO sb_friend_mail(code,recipient,accepted) VALUES(?,?,?)")
        .bind(code, recipient, Date.now()).run();
    } catch {
      console.warn("friend_invite_delivery_unconfirmed");
    }
  })());
  return json({ accepted: true }, 202);
}

// Mail scanners may open links. Only an explicit form POST can change the preference.
// The fragment keeps the capability out of request URLs and referrers.
export async function stopFriendInvites(req: Request, env: Env) {
  const { id: lang, tag, dir, strings } = inviteEdition(new URL(req.url).searchParams.get("lang"));
  const post = req.method === "POST";
  if (post) {
    if (req.headers.get("origin") !== env.BETTER_AUTH_URL) return errorResponse(403, "origin_denied");
    const data = new URLSearchParams(new TextDecoder().decode(await readBoundedBody(req, 512)));
    const recipient = data.get("recipient");
    const signature = data.get("signature");
    if (!recipient || !signature || !constantTimeEqual(signature, await digest(env, "friend-stop", recipient)))
      return errorResponse(400, "invalid_request");
    await env.DB.prepare("INSERT OR IGNORE INTO sb_friend_invite_stops(recipient) VALUES(?)").bind(recipient).run();
  }
  const nonce = crypto.randomUUID();
  const content = post ? `<p>${escape(strings.stopped)}</p>` :
    `<form method="post" action="${stopPath}?lang=${lang}"><input type="hidden" name="recipient"><input type="hidden" name="signature">
    <button disabled>${escape(strings.stop)}</button></form>
    <script nonce="${nonce}">const params=new URLSearchParams(location.hash.slice(1));
    for(const field of document.querySelectorAll("input"))field.value=params.get(field.name)||"";
    document.querySelector("button").disabled=!params.has("signature");</script>`;
  return new Response(`<!doctype html><html lang="${tag}" dir="${dir}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>StartupBot</title>
    <style nonce="${nonce}">body{font:16px system-ui;text-align:center;margin:12vh auto;padding:1rem}button{font:inherit;padding:1rem;cursor:pointer}</style>
    <main><h1>StartupBot</h1>${content}</main></html>`, { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "same-origin",
    "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  } });
}
