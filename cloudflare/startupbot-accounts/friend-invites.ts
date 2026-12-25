import { friendAddress, friendDownloadUrl, inviteEdition } from "../../shared/friend-invite";
import { accountSession, type ControlPlaneAuth } from "../control-plane/src/auth";
import { errorResponse, json, readBoundedBody, readBoundedJSON } from "../control-plane/src/http";
import { constantTimeEqual, digest } from "../control-plane/src/standalone-crypto";
import { limit } from "./challenge";

const hour = 60 * 60 * 1000;
const stopPath = "/friend-invites/stop";
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// The only variable header content comes from this authenticated account.
export function inviter(user: { name?: string | null; username?: string; nickname?: string }, email: string) {
  for (const value of [user.username, user.nickname, user.name]) {
    if (typeof value !== "string" || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) continue;
    const label = value.normalize("NFC").trim().replace(/ +/g, " ");
    if (/^[\p{L}\p{N}][\p{L}\p{N}\p{M} _’'-]{0,47}$/u.test(label)) return label;
  }
  return email;
}

async function invitation(env: Env, sender: string, label: string, to: string, recipient: string, language: string) {
  const { id: lang, tag, dir, strings } = inviteEdition(language);
  const subject = strings.subject.replace("{sender}", () => dir === "rtl" ? "\u2068" + label + "\u2069" : label);
  const { body, download: action, stop } = strings;
  const url = friendDownloadUrl(lang);
  const signature = await digest(env, "friend-stop", recipient);
  const fragment = new URLSearchParams({ recipient, signature });
  const unsubscribe = `${env.BETTER_AUTH_URL}${stopPath}?lang=${lang}#${fragment}`;
  const text = [subject, sender, body, action + "\n" + url, stop + "\n" + unsubscribe].join("\n\n");
  const html = `<!doctype html><html lang="${tag}" dir="${dir}"><body>
    <main style="max-width:520px;margin:auto;padding:24px;font:16px/1.6 system-ui,sans-serif">
    <strong>StartupBot</strong><h1 style="font-size:22px">${escape(subject)}</h1><p dir="ltr">${escape(sender)}</p>
    <p>${escape(body)}</p><p><a href="${url}" style="display:inline-block;padding:10px 20px;border-radius:24px;color:white;background:#18263b">${escape(action)}</a></p>
    <p style="font-size:13px"><a href="${escape(unsubscribe)}">${escape(stop)}</a></p>
    </main></body></html>`;
  return { to, replyTo: sender, from: { email: env.EMAIL_FROM, name: "StartupBot" }, subject, text, html };
}

export async function inviteFriend(req: Request, env: Env, auth: ControlPlaneAuth) {
  if (req.headers.get("origin") !== env.BETTER_AUTH_URL) return errorResponse(403, "origin_denied");
  const session = req.headers.has("authorization")
    ? await accountSession(req, auth)
    : await auth.api.getSession({ headers: req.headers, query: { disableCookieCache: true, disableRefresh: true } });
  if (!session?.user.emailVerified || session.session.expiresAt.getTime() <= Date.now()) return errorResponse(401, "unauthorized");
  const sender = friendAddress(session.user.email);
  const body = await readBoundedJSON(req, 1024);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(k => !["email", "sender", "lang"].includes(k))) return errorResponse(400, "invalid_request");
  if (!sender || body.sender !== sender) return errorResponse(401, "unauthorized");
  const email = friendAddress(body.email);
  if (!email || email === sender || typeof body.lang !== "string") return errorResponse(400, "invalid_request");
  const lang = inviteEdition(body.lang).id;
  await limit(env, "friend-sender", session.user.id, 5, 24 * hour);
  await limit(env, "friend-ip", req.headers.get("cf-connecting-ip") ?? "local", 20, hour);
  const recipient = await digest(env, "friend-recipient", email);
  await limit(env, "friend-recipient", recipient, 1, 24 * hour);
  // A private opt-out must not disclose a recipient's preference to the sender.
  await limit(env, "friend-global", "daily", 50, 24 * hour);
  const stopped = await env.DB.prepare("SELECT 1 FROM sb_friend_invite_stops WHERE recipient=?").bind(recipient).first();
  if (!stopped) {
    try {
      await env.EMAIL.send(await invitation(env, sender, inviter(session.user, sender), email, recipient, lang));
    } catch {
      // Keep the reservation when the provider may already have accepted the message.
      return errorResponse(503, "invite_unavailable");
    }
  }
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
