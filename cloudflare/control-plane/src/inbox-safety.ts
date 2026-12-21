import { HTTPError } from "./http";

export const day = 86_400_000;

// The primary key counts each recipient once. Bound both lookups by the threshold.
function reported(sender: string, now: string, daily: number, weekly: number) {
  const threshold = (days: number, count: number) => `EXISTS (
    SELECT 1 FROM inbox_spam_reports WHERE sender=${sender} AND unsolicited=1
      AND created>=(${now})-${days * day} LIMIT 1 OFFSET ${count - 1})`;
  return `(${threshold(1,daily)} OR ${threshold(7,weekly)})`;
}

export const outreachPaused = (sender: string, now: string) => reported(sender,now,3,6);

// Visible only on pending incoming direct requests. A new warning outranks a previous dismissal.
export const requestBanner = `CASE WHEN m.state='pending' AND r.kind='direct' AND m.person!=r.owner THEN
  CASE WHEN ${reported("r.owner","?3",2,6)} THEN 'warning'
    WHEN EXISTS (SELECT 1 FROM inbox_hidden_request_banners b WHERE b.room=m.room AND b.person=m.person)
      THEN 'hidden' ELSE 'normal' END END`;

export async function checkOutreach(db: D1Database, sender: string) {
  const paused = await db.prepare(`SELECT 1 WHERE ${outreachPaused("?1","?2")}`)
    .bind(sender,Date.now()).first();
  if (paused) throw new HTTPError(429, "outreach_paused");
}

export function spamReport(db: D1Database, user: string, room: string) {
  return db.prepare(`INSERT INTO inbox_spam_reports(reporter,sender,created,unsolicited)
    SELECT ?1,peer.person,?3,self.state='pending' AND r.owner=peer.person
    FROM inbox_rooms r JOIN inbox_members self ON self.room=r.id AND self.person=?1
    JOIN inbox_members peer ON peer.room=r.id AND peer.person!=?1 AND peer.state='active'
    WHERE r.id=?2 AND r.kind='direct'
    ON CONFLICT(reporter,sender) DO UPDATE SET created=excluded.created,unsolicited=excluded.unsolicited
    WHERE inbox_spam_reports.created < ?3 - ${day}
      AND (excluded.unsolicited=1 OR inbox_spam_reports.unsolicited=0
        OR inbox_spam_reports.created < ?3 - ${7 * day})`).bind(user,room,Date.now());
}

export const attachmentExtensions = [
  "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "avif",
  "mp3", "wav", "m4a", "webm", "mp4", "mov",
  "pdf", "docx", "xlsx", "pptx", "txt", "csv", "md", "markdown",
];

export function checkAttachmentName(name: string) {
  const parts = name.normalize("NFKC").toLowerCase().split(".");
  if (parts.length < 2 || !attachmentExtensions.includes(parts.at(-1)!) ||
      /[\p{Cf}]/u.test(name) || parts.slice(1,-1).some(part =>
        /^(?:exe|msi|bat|cmd|ps1|vbs|js|scr|lnk|apk|dmg|pkg|app|sh|html?|svg|zip|rar|7z|docm|xlsm|pptm)$/.test(part.trim())))
    throw new HTTPError(415, "attachment_blocked");
}

// Reject recognizable executable or active content even when the filename is permitted.
// Prefix filtering cannot certify a document as virus-free.
export function checkAttachmentBytes(bytes: Uint8Array) {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  const magic = Array.from(bytes.subarray(0, 4), b => b.toString(16).padStart(2, "0")).join("");
  if (/^(?:4d5a|7f454c46|feedfa(?:ce|cf)|(?:ce|cf)faedfe|cafebabe|d0cf11e0|52617221|377abcaf)/.test(magic) ||
      /^(?:#!|<!doctype\s+html|<(?:html|script|svg|iframe|hta:application)\b)/i.test(prefix))
    throw new HTTPError(415, "attachment_blocked");
}

const firstMessageLink = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:^|[^\p{L}\p{N}_])(?:[\p{L}\p{N}-]+\.)+[a-z]{2,}(?:\b|\/))/iu;

export function unsafeIntroduction(value: string) {
  const text = value.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/。|\[\.\]|\(\.\)/gu, ".");
  if (firstMessageLink.test(text) || /\b(?:https?|ftp|javascript|file):|\bdata:(?:\w+\/|,)|\b(?:\d{1,3}\.){3}\d{1,3}\b/iu.test(text)) return true;
  const request = /(?:^|[.!?]\s*)(?:(?:please|kindly|(?:can|could|would) you(?: please)?)\s+)?(?:send|give|tell|share|forward|reply with)\s+(?:me\s+|us\s+)?(?:your\s+|the\s+)?(?:otp|(?:login|verification|2fa|one[- ]time) code|password|seed phrase|recovery phrase)\b/iu;
  return request.test(text) || /(?:^|[.!?]\s*)(?:vui lòng |hãy )?gửi (?:cho )?(?:tôi |mình )?(?:mã (?:otp|xác minh|đăng nhập)|mật khẩu)/iu.test(text);
}

export async function limit(db: D1Database, user: string, action: string, max: number, window: number, cost = 1) {
  if (cost < 1 || cost > max) throw new HTTPError(429, "rate_limited");
  const now = Date.now();
  const result = await db
    .prepare(
      `INSERT INTO control_action_rate_limits
    (user_id, action, window_started_at, attempts, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, action) DO UPDATE SET
      attempts = CASE WHEN window_started_at <= ? THEN excluded.attempts ELSE attempts+excluded.attempts END,
      window_started_at = CASE WHEN window_started_at <= ? THEN excluded.updated_at ELSE window_started_at END,
      updated_at = excluded.updated_at WHERE window_started_at <= ? OR attempts+excluded.attempts <= ?`,
    )
    .bind(user, action, now, cost, now, now - window, now - window, now - window, max)
    .run();
  if (!result.meta.changes) throw new HTTPError(429, "rate_limited");
}
