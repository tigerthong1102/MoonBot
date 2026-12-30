import { renderInvitation } from "./invitation-template";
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

// Only database identities and the configured application origin can enter the template.
export function invitationMessage(origin: string, row: Invitation, room?: string) {
  if (!/^[a-z][a-z0-9_-]{2,29}$/i.test(row.sender) || !/^[0-9a-f-]{36}$/.test(row.token) ||
      (room !== undefined && !/^[0-9a-f-]{36}$/.test(room))) throw Error("Invalid invitation identity");
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password) throw Error("Invalid invitation origin");
  const language = invitationLanguage(row.locale);
  const { subject, intro, hint, action, stop } = invitations[language];
  const open = base.origin + (room ? "/conversation/" + room + "?lang=" + language : "/?lang=" + language + "#contact=" + row.sender);
  const unsubscribe = base.origin + "/#stop=" + row.token + "&lang=" + language;
  const heading = intro.replace("{sender}", "@" + row.sender);
  return renderInvitation({ email: row.email, language, subject, heading, hint, action, open, stop, unsubscribe });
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
