import logo from "./inbox-logo.json";
import ios from "./inbox-ios-qr.json";
import languages from "../../../shared/localization/registry.json";
import invitations from "./inbox-invitation-copy.json";
import { languageCandidates } from "../../../shared/localization/languages";
import { day, outreachPaused } from "./inbox-safety";
import type { InboxEnv } from "./personal-inbox-worker";

const aliases = new Map(languages.flatMap(({ id, tag, aliases }) =>
  [id, tag, ...aliases].map(name => [name.toLowerCase(), id] as const)));

export function isInvitationLanguage(value: string) {
  return Object.hasOwn(invitations, value);
}

function invitationLanguage(locale: string | null) {
  for (const key of languageCandidates(locale ?? "")) {
    const id = aliases.get(key);
    if (id && Object.hasOwn(invitations, id)) return id as keyof typeof invitations;
  }
  return "en";
}

type Invitation = {
  email: string;
  token: string;
  sender: string;
  locale: string | null;
};

const escapeHTML = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

// Only database identities and the configured application origin can enter the template.
export function invitationMessage(origin: string, row: Invitation, room?: string) {
  if (!/^[a-z][a-z0-9_-]{2,29}$/i.test(row.sender) || !/^[0-9a-f-]{36}$/.test(row.token) ||
      (room !== undefined && !/^[0-9a-f-]{36}$/.test(room))) throw Error("Invalid invitation identity");
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password) throw Error("Invalid invitation origin");
  const language = invitationLanguage(row.locale);
  const { subject, intro, hint, action, about, pitch, stop } = invitations[language];
  const metadata = languages.find(item => item.id === language)!;
  const open = base.origin + (room ? "/conversation/" + room + "?lang=" + language : "/?lang=" + language + "#contact=" + row.sender);
  const unsubscribe = base.origin + "/#stop=" + row.token + "&lang=" + language;
  const heading = intro.replace("{sender}", "@" + row.sender);
  const desktop = "https://startupbot.ai/" + (language === "zh" ? "zh-cn" : language) + "/download/";
  const web = "https://app.startupbot.ai/";
  const text = [heading, hint, action + "\n" + open, "Build Your AI Team", about, ...pitch,
    "macOS · Windows · Linux\n" + desktop, "iOS · App Store\n" + ios.url, web, stop + "\n" + unsubscribe].join("\n\n");
  const html = `<!doctype html>
<html lang="${metadata.tag}" dir="${metadata.dir}"><body style="margin:0;background:#f5f6f8;color:#17191d;font-family:Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:500px;background:#fff;border:1px solid #e4e7eb;border-radius:20px">
<tr><td style="padding:32px 28px;text-align:${metadata.dir === "rtl" ? "right" : "left"}">
<table role="presentation" cellpadding="0" cellspacing="0" dir="ltr"><tr>
<td width="46" valign="middle"><img src="cid:startupbot-logo" alt="" width="40" height="40" style="display:block;border:0"></td>
<td valign="middle" style="font-size:19px;line-height:24px;font-weight:700;letter-spacing:-0.4px">StartupBot</td>
</tr></table>
<h1 style="font-size:24px;line-height:1.35;margin:24px 0 12px;overflow-wrap:anywhere">${escapeHTML(heading)}</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.55;color:#444b57">${escapeHTML(hint)}</p>
<a href="${escapeHTML(open)}" style="display:inline-block;background:#17191d;border-radius:24px;color:#fff;padding:14px 22px;font-size:16px;font-weight:700;text-decoration:none"><strong>${escapeHTML(action)}</strong></a>
<div style="border-top:1px solid #e4e7eb;margin-top:32px;padding-top:20px">
<h2 style="font-size:19px;line-height:1.35;margin:0 0 10px">Build Your AI Team</h2>
${[about,...pitch].map(paragraph => `<p style="font-size:15px;line-height:1.55;color:#444b57;margin:0 0 12px">${escapeHTML(paragraph)}</p>`).join("")}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="font-size:14px;line-height:2.2;overflow-wrap:anywhere">
<a style="color:#1856a6" href="${desktop}">macOS · Windows · Linux</a><br>
<a style="color:#1856a6" href="${ios.url}">iOS · App Store</a><br>
<a style="color:#1856a6" dir="ltr" href="${web}">app.startupbot.ai</a></td>
<td align="center" width="92"><a href="${ios.url}"><img src="cid:startupbot-ios" alt="iOS · App Store" width="90" height="90" style="display:block;border:0"></a><span style="font-size:12px;color:#565e6b">iOS</span></td>
</tr></table></div>
<div style="border-top:1px solid #e4e7eb;margin-top:32px;padding-top:20px">
<a href="${escapeHTML(unsubscribe)}" style="font-size:13px;line-height:1.6;color:#565e6b">${escapeHTML(stop)}</a>
</div></td></tr></table></td></tr></table></body></html>`;
  return {
    to: row.email, subject, text, html,
    attachments: [{ disposition: "inline" as const, contentId: "startupbot-ios", type: "image/png",
      filename: "startupbot-ios.png", content: Uint8Array.from(atob(ios.png), c => c.charCodeAt(0)) },
      { disposition: "inline" as const, contentId: "startupbot-logo", type: "image/png",
        filename: "startupbot.png", content: Uint8Array.from(atob(logo.png), c => c.charCodeAt(0)) }],
  };
}

export async function sendInvitation(env: InboxEnv, row: Invitation, room?: string) {
  await env.EMAIL.send({
    from: { email: env.EMAIL_FROM, name: "StartupBot" },
    ...invitationMessage(env.BETTER_AUTH_URL, row, room),
  });
}

// The address and locale never cross back to a caller inviting by username.
// The same per-address cooldown applies to guests, members and Twin owners.
export async function inviteMember(
  env: InboxEnv, ctx: ExecutionContext, room: string, actor: string, address: string, fallback = "en",
) {
  const db = env.DB;
  const now = Date.now();
  const eligible = `SELECT m.person FROM inbox_members m
    JOIN inbox_rooms r ON r.id=m.room JOIN "user" u ON u.id=m.person AND u.emailVerified=1
    JOIN inbox_members inviter ON inviter.room=m.room AND inviter.person=?2 AND inviter.state='active'
    LEFT JOIN inbox_twin_handles h ON h.owner=m.person
    WHERE m.room=?1 AND m.state='pending' AND m.person!=?2 AND r.twin_dm=0
    AND (u.email=?3 OR '@'||h.handle=?3)
    AND (r.owner=?2 OR (r.kind='group' AND inviter.admin=1))
    AND NOT EXISTS (SELECT 1 FROM inbox_blocks b WHERE
      (b.person=m.person AND b.sender IN (?2,r.owner)) OR (b.sender=m.person AND b.person IN (?2,r.owner)))
    AND NOT EXISTS (SELECT 1 FROM inbox_group_bans b WHERE b.room=m.room AND b.person=m.person)
    AND NOT ${outreachPaused("?2", "?4")}`;
  const args = [room, actor, address, now];
  const [, , , result] = await db.batch<Invitation>([
    db.prepare(`UPDATE inbox_rooms SET contact_requested=1
      WHERE id=?1 AND contact_requested=0 AND contact_peer IN (${eligible})`).bind(...args),
    db.prepare(`INSERT OR IGNORE INTO inbox_mail_preferences(email,token)
      SELECT email,?5 FROM "user" WHERE id IN (${eligible})`).bind(...args, crypto.randomUUID()),
    db.prepare(`UPDATE inbox_members SET invitation_claimed=1
      WHERE room=?1 AND invitation_claimed=0 AND person IN (${eligible})`).bind(...args),
    db.prepare(`UPDATE inbox_mail_preferences SET last_attempt=?4
      WHERE changes()=1 AND disabled=0 AND last_attempt<?5 AND email IN
        (SELECT email FROM "user" WHERE id IN (${eligible}))
      RETURNING email,token,(SELECT handle FROM inbox_twin_handles WHERE owner=?2) AS sender,
        (SELECT l.locale FROM inbox_languages l JOIN "user" u ON u.id=l.person
          WHERE u.email=inbox_mail_preferences.email) AS locale`).bind(...args, now - day),
  ]);
  const row = result.results[0];
  if (row?.sender) ctx.waitUntil(sendInvitation(env, { ...row, locale: row.locale || fallback }, room).catch(() => console.error("inbox invitation delivery failed")));
}
