import { sendOTPEmail } from "../control-plane/src/email";
import factors from "../../shared/friend-invites/referral-factor.json";
import { HTTPError } from "../control-plane/src/http";
import { constantTimeEqual, digest, generateRandomString } from "../control-plane/src/standalone-crypto";

const minute = 60_000;
type EmailPurpose = "signup" | "reset" | "legacy" | "mobile";
type Purpose = EmailPurpose | "email-otp" | "totp" | "staff" | "ref-mail" | "ref-factor";
export const staffWindow=120_000;
export interface Challenge {
  subject: string;
  challengeId: string;
  purpose: Purpose;
  email: string;
  revision: string | null;
  digest: string | null;
}

export async function limit(env: Env, name: string, subject: string, max: number, duration = minute) {
  const now = Date.now();
  const bucket = await digest(env, "limit", name, subject);
  const result = await env.DB.prepare(`INSERT INTO sb_auth_limit VALUES (?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN expires<=? THEN 1 ELSE attempts+1 END,
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END
    WHERE expires<=? OR attempts<?`).bind(bucket, now + duration, now, now, now, max).run();
  if (!result.meta.changes) throw new HTTPError(429, "rate_limited");
}

async function reserveSignup(env: Env) {
  const [short, long] = await Promise.all([
    digest(env, "limit", "public-mail-minute", "signup"),
    digest(env, "limit", "public-mail-hour", "signup"),
  ]);
  // Charge both windows atomically for every signup. Later requests must not reveal
  // whether a previous address already belonged to an account.
  const result = await env.DB.prepare(`WITH windows(bucket, ceiling, duration) AS (
      VALUES (?1, 30, ?3), (?2, 300, ?4)
    )
    INSERT INTO sb_auth_limit (bucket, attempts, expires)
      SELECT bucket, 1, ?5 + duration FROM windows
      WHERE NOT EXISTS (
        SELECT 1 FROM sb_auth_limit l JOIN windows w USING (bucket)
        WHERE l.expires > ?5 AND l.attempts >= w.ceiling
      )
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN expires<=?5 THEN 1 ELSE attempts+1 END,
      expires=CASE WHEN expires<=?5 THEN excluded.expires ELSE expires END`)
    .bind(short, long, minute, 60 * minute, Date.now()).run();
  if (result.meta.changes !== 2) throw new HTTPError(429, "rate_limited");
}

export async function cleanup(env: Env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sb_password_failure WHERE expires<=?").bind(now),
    env.DB.prepare("DELETE FROM sb_auth_limit WHERE expires<=?").bind(now),
    env.DB.prepare("DELETE FROM sb_trusted_device WHERE expiresAt<=?").bind(now),
    env.DB.prepare("DELETE FROM sb_challenge WHERE expires<=?").bind(now),
  ]);
}

export async function challenge(env: Env, ctx: ExecutionContext, purpose: Purpose,
  email: string, revision: string | null, eligible = true, language = "vi", prior: D1PreparedStatement[] = []) {
  const mail = purpose !== "totp" && purpose !== "ref-factor";
  const referral=purpose==="ref-mail" || purpose==="ref-factor";
  if (mail) {
    const prefix = purpose === "legacy" ? "legacy-" : purpose==="staff" ? "staff-" : referral ? "referral-" : "";
    await limit(env, prefix + "send", email, 1);
    await limit(env, prefix + "mail", email, 3, 15 * minute);
    if (purpose === "signup" || purpose === "mobile") await reserveSignup(env);
  }
  const challengeId = generateRandomString(40);
  const id = await digest(env, "challenge", challengeId);
  const subject = purpose === "ref-mail" || purpose === "staff" || purpose === "signup" || purpose === "reset" || purpose === "legacy" || purpose === "mobile" ? await digest(env, purpose, email) : id;
  const otp = mail ? generateRandomString(8, "0-9") : "";
  const hash = mail ? await digest(env, "otp", subject, id, otp) : null;
  // Even ineligible addresses take the same path, with an unusable challenge.
  const expires = Date.now() + (eligible ? (purpose==="staff" || referral ? staffWindow : 10 * minute) : 0);
  const insert=env.DB.prepare(`INSERT OR REPLACE INTO sb_challenge
    (subject, challengeId, purpose, email, revision, digest, expires) VALUES (?,?,?,?,?,?,?)`)
    .bind(subject, id, purpose, email, revision, hash, expires);
  if (prior.length) await commit(env,[...prior,insert]);
  else await insert.run();
  if ((purpose==="staff" || purpose==="ref-mail") && eligible) {
    const tag=Object.hasOwn(factors,language) ? language as keyof typeof factors : "en";
    const [subject,message]=factors[tag].slice(6);
    const delivery=Promise.resolve().then(()=>env.EMAIL.send({to:email,from:{email:env.EMAIL_FROM,name:"StartupBot"},subject,
        text:[subject,otp,message].join("\n\n"),
        html:`<div dir="auto"><p>${subject}</p><p style="font-size:28px;font-weight:bold" dir="ltr">${otp}</p><p>${message}</p></div>`}));
    const completion=delivery.catch(async()=>{
      await env.DB.prepare("DELETE FROM sb_challenge WHERE challengeId=?").bind(id).run();
      if (purpose==="staff") throw new HTTPError(503,"mail_unavailable");
    });
    // The public address step must respond identically regardless of delivery.
    if (purpose==="ref-mail") ctx.waitUntil(completion);
    else await completion;
  } else if (mail && eligible) {
    const type = purpose === "reset" ? "forget-password" : "sign-in";
    const warning = language === "en" ? "Never share this code, even with support. Only enter it on the StartupBot page you opened." : "Không chia sẻ mã này với bất kỳ ai, kể cả người tự xưng là nhân viên StartupBot. Chỉ nhập mã trong ứng dụng hoặc trang đăng nhập do chính bạn mở. Never share this code, even with support.";
    ctx.waitUntil(sendOTPEmail({ async send(message) {
      await env.EMAIL.send({
        ...message,
        text: message.text + "\n\n" + warning,
        html: message.html.includes("</body>")
          ? message.html.replace("</body>", "<p>" + warning + "</p></body>")
          : message.html + "<p>" + warning + "</p>",
      });
    } },
      env.EMAIL_FROM, { email, otp, type }, crypto.randomUUID(), "StartupBot", language));
  }
  return challengeId;
}

export function invalid(): never {
  throw new HTTPError(401, "invalid_credentials");
}

export async function attempt(env: Env, input: { purpose: EmailPurpose; email: string } | { challengeId: string; scope?: "staff" | "ref-mail" | "ref-factor" }, code: string) {
  const byId = "challengeId" in input;
  const key = byId ? await digest(env, "challenge", input.challengeId) : await digest(env, input.purpose, input.email);
  const row = await env.DB.prepare(`UPDATE sb_challenge SET attempts=attempts+1
    WHERE ${byId ? "challengeId" : "subject"}=? AND expires>? AND attempts<5 RETURNING *`)
    .bind(key, Date.now()).first<Challenge>();
  if (!row || (byId && (input.scope ? row.purpose!==input.scope :
    row.purpose !== "email-otp" && row.purpose !== "totp"))) invalid();
  if (row.purpose !== "totp" && row.purpose !== "ref-factor") {
    const hash = await digest(env, "otp", row.subject, row.challengeId, code);
    if (!row.digest || !constantTimeEqual(hash, row.digest)) invalid();
  }
  return row;
}

// The initial reservation bounds parallel guesses. A verified OTP must survive a failed final write,
// even when four incorrect attempts preceded it. Only the transactional DELETE spends the code.
export async function releaseValidAttempt(env: Env, row: Challenge) {
  await env.DB.prepare("UPDATE sb_challenge SET attempts=attempts-1 WHERE challengeId=? AND attempts>0")
    .bind(row.challengeId).run();
}

export function consume(env: Env, row: Challenge) {
  return env.DB.prepare("DELETE FROM sb_challenge WHERE challengeId=? AND expires>?")
    .bind(row.challengeId, Date.now());
}

// D1 batch only rolls back on SQL errors. A losing guard must fail inside the transaction.
export async function commit(env: Env, required: D1PreparedStatement[], cleanup: D1PreparedStatement[] = []) {
  const statements = required.flatMap(write => [
    write,
    env.DB.prepare("INSERT INTO sb_auth_guard SELECT changes() WHERE changes() <> 1"),
  ]);
  try {
    await env.DB.batch([...statements, ...cleanup]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("sb_expected_single_write")) invalid();
    throw error;
  }
}
