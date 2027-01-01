import { publishedCopy } from "./referral-copy";
import copy from "../../shared/friend-invites/referral-dashboard.json";
import { inviteEdition } from "../../shared/friend-invite";

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function preferLanguage(db: D1Database, code: string, language: string, explicit = false) {
  await db.prepare(`INSERT INTO sb_friend_activity(code,language) VALUES(?,?)
    ON CONFLICT(code) DO UPDATE SET language=excluded.language
    WHERE language IS NULL OR (? AND language<>excluded.language)`).bind(code, language, Number(explicit)).run();
}

export async function notifyInviter(env: Env, buyer: string) {
  try {
    const row = await env.DB.prepare(`UPDATE sb_friend_joins SET notice=
      CASE WHEN (SELECT a.notices FROM sb_friend_activity a WHERE a.code=sb_friend_joins.code)=0
      THEN 'off' ELSE 'claimed' END WHERE buyer=? AND notice IS NULL
      RETURNING code, masked, notice`).bind(buyer).first<{code:string; masked:string; notice:string}>();
    if (!row?.masked || row.notice !== "claimed") return;
    const receiver = await env.DB.prepare(`SELECT u.email, a.language FROM sb_friend_codes c
      JOIN "user" u ON c.owner=u.id LEFT JOIN sb_friend_activity a ON a.code=c.code
      WHERE c.code=? AND u.emailVerified=1 AND coalesce(a.notices,1)=1`).bind(row.code)
      .first<{email:string; language:string|null}>();
    if (!receiver) return;
    const { id, tag, dir } = inviteEdition(receiver.language ?? "en");
    const custom = await publishedCopy(env.DB,id);
    const defaults = copy[id as keyof typeof copy];
    const text = {subject:custom.noticeSubject ?? defaults.subject, detail:custom.detail ?? defaults.detail,
      dashboard:custom.dashboard ?? defaults.dashboard};
    const friend = dir === "rtl" ? "\u2066" + row.masked + "\u2069" : row.masked;
    const subject = text.subject.replace("{friend}", () => friend);
    const url = "https://app.startupbot.ai/referrals" + (id === "en" ? "" : "?lang=" + encodeURIComponent(id));
    const html = `<!doctype html><html lang="${tag}" dir="${dir}"><body style="background:#f6f7fb;margin:0;padding:24px">
      <div style="max-width:480px;margin:auto;background:#fff;color:#161923;padding:28px;border-radius:18px;font:16px/1.6 Arial,sans-serif">
      <strong>StartupBot</strong><h1 style="font-size:22px;overflow-wrap:anywhere">${escape(subject)}</h1>
      <p>${escape(text.detail)}</p><a href="${escape(url)}" style="display:inline-block;background:#161923;color:white;padding:10px 18px;border-radius:28px;text-decoration:none">${escape(text.dashboard)}</a></div></body></html>`;
    let delivery = "unconfirmed";
    try {
      await env.EMAIL.send({ to:receiver.email, from:{email:env.EMAIL_FROM,name:"StartupBot"},
        subject, html, text:[subject, text.detail, text.dashboard, url].join("\n\n") });
      delivery = "accepted";
    } finally {
      await env.DB.prepare("UPDATE sb_friend_joins SET notice=? WHERE buyer=? AND notice='claimed'")
        .bind(delivery, buyer).run();
    }
  } catch {
    console.warn("friend_notice_unconfirmed");
  }
}

export async function drainNotices(env: Env) {
  const rows = await env.DB.prepare(`SELECT buyer FROM sb_friend_joins
    WHERE notice IS NULL AND joined>? ORDER BY joined LIMIT 20`).bind(Date.now()-2*86400000).all<{buyer:string}>();
  for (const {buyer} of rows.results) await notifyInviter(env,buyer);
}
