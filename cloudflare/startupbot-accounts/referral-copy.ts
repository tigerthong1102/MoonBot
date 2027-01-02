import { errorResponse, json } from "../control-plane/src/http";
import { referralAmounts } from "../../shared/friend-invites/currency.mjs";
import { inviteEdition } from "../../shared/friend-invite";
import dashboard from "../../shared/friend-invites/referral-dashboard.json";
import invitation from "./referral-text.json";
import slogans from "./referral-titles.json";

const rules = {
  title: [80, ""], dashboard: [64, ""], slogan: [72, ""],
  subject: [150, "{sender}"], hint: [300, ""], join: [56, ""],
  noticeSubject: [150, "{friend}"], detail: [300, ""], shareCopy: [210, "{amount}"],
} as const;
type Field = keyof typeof rules;
type Row = {field: Field; value: string|null; revision: number; previous: string|null};
type Edition = keyof typeof dashboard;

function valid(field: Field, value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) return false;
  const [limit, token] = rules[field];
  if (value.length > limit || /[<>\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)) return false;
  const plain = token ? value.replace(token, "") : value;
  return (!token || plain !== value) && !/[{}]|:\/\/|www\.|[\p{L}\p{N}]\.[a-z]{2,}\b/iu.test(plain)
    && /[\p{L}\p{N}]/u.test(plain);
}

export async function publishedCopy(db: D1Database, locale: string): Promise<Partial<Record<Field,string>>> {
  const result: Partial<Record<Field,string>> = {};
  try {
    const {results} = await db.prepare("SELECT field,value FROM sb_referral_copy WHERE locale=? AND value IS NOT NULL")
      .bind(locale).all<Row>();
    for (const {field,value} of results) {
      if (Object.hasOwn(rules,field) && valid(field,value)) result[field] = value;
    }
  } catch {
    return {};
  }
  return result;
}

export async function copyEditor(db: D1Database, owner: string, body: Record<string,unknown>) {
  const {id, strings, tag} = inviteEdition(body.lang);
  if (body.lang !== id) return errorResponse(400,"invalid_request");
  const locale = id as Edition;
  const text = dashboard[locale];
  const defaults: Record<Field,string> = {
    title: strings.title, dashboard: text.dashboard, slogan: slogans[locale],
    subject: strings.subject, hint: invitation[locale].hint, join: invitation[locale].join,
    noticeSubject: text.subject, detail: text.detail, shareCopy: text.shareCopy,
  };
  if (body.action === "publishCopy") {
    const {field,revision,value} = body;
    if (typeof field !== "string" || !Object.hasOwn(rules, field) ||
        typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
      return errorResponse(400,"invalid_request");
    const key = field as Field;
    const next = value === defaults[key] ? null : value;
    if (next !== null && !valid(key,next)) return json({issue:"invalid"});
    const written = await db.prepare(`INSERT INTO sb_referral_copy(locale,field,revision,value,editor,changed)
      SELECT ?1,?2,?3+1,?4,?5,?6 WHERE ?3=0 OR EXISTS(
        SELECT 1 FROM sb_referral_copy WHERE locale=?1 AND field=?2 AND revision=?3)
      ON CONFLICT(locale,field) DO UPDATE SET previous=value,value=excluded.value,
        revision=excluded.revision,editor=excluded.editor,changed=excluded.changed
      WHERE sb_referral_copy.revision=?3`).bind(locale,key,revision,next,owner,Date.now()).run();
    if (!written.meta.changes) return json({issue:"conflict"});
  }
  const {results} = await db.prepare("SELECT field,revision,value,previous FROM sb_referral_copy WHERE locale=?")
    .bind(locale).all<Row>();
  return json({exampleAmount:referralAmounts(tag,[1000])[1000],fields:(Object.keys(rules) as Field[]).map(field=>{
    const row = results.find(r=>r.field===field);
    const fallback = defaults[field];
    return {field, fallback, value:row?.value ?? fallback, revision:row?.revision ?? 0,
      previous:row ? row.previous ?? fallback : null, limit:rules[field][0], token:rules[field][1]};
  })});
}
