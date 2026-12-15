import { sendOTPEmail } from "../control-plane/src/email";
import { HTTPError } from "../control-plane/src/http";
import { constantTimeEqual, digest, generateRandomString } from "../control-plane/src/standalone-crypto";

const minute = 60_000;
type Purpose = "signup" | "reset" | "email-otp" | "totp";
interface Challenge {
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
  email: string, revision: string | null, eligible = true) {
  const mail = purpose !== "totp";
  if (mail) {
    await limit(env, "send", email, 1);
    await limit(env, "mail", email, 3, 15 * minute);
  }
  const subject = await digest(env, purpose, email);
  const challengeId = generateRandomString(40);
  const id = await digest(env, "challenge", challengeId);
  const otp = mail ? generateRandomString(8, "0-9") : "";
  const hash = mail ? await digest(env, "otp", subject, id, otp) : null;
  // Even ineligible addresses take the same path, with an unusable challenge.
  const expires = Date.now() + (eligible ? 10 * minute : 0);
  await env.DB.prepare(`INSERT OR REPLACE INTO sb_challenge
    (subject, challengeId, purpose, email, revision, digest, expires) VALUES (?,?,?,?,?,?,?)`)
    .bind(subject, id, purpose, email, revision, hash, expires).run();
  if (mail && eligible) {
    const type = purpose === "reset" ? "forget-password" : "sign-in";
    const warning = "Không chia sẻ mã này với bất kỳ ai, kể cả người tự xưng là nhân viên StartupBot. Chỉ nhập mã trong ứng dụng hoặc trang đăng nhập do chính bạn mở. Never share this code, even with support.";
    ctx.waitUntil(sendOTPEmail({ async send(message) {
      await env.EMAIL.send({
        ...message,
        text: message.text + "\n\n" + warning,
        html: message.html.includes("</body>")
          ? message.html.replace("</body>", "<p>" + warning + "</p></body>")
          : message.html + "<p>" + warning + "</p>",
      });
    } },
      env.EMAIL_FROM, { email, otp, type }, crypto.randomUUID(), "StartupBot", "vi"));
  }
  return challengeId;
}

export function invalid(): never {
  throw new HTTPError(401, "invalid_credentials");
}

export async function attempt(env: Env, input: { purpose: "signup" | "reset"; email: string } | { challengeId: string }, code: string) {
  const byId = "challengeId" in input;
  const key = byId ? await digest(env, "challenge", input.challengeId) : await digest(env, input.purpose, input.email);
  const row = await env.DB.prepare(`UPDATE sb_challenge SET attempts=attempts+1
    WHERE ${byId ? "challengeId" : "subject"}=? AND expires>? AND attempts<5 RETURNING *`)
    .bind(key, Date.now()).first<Challenge>();
  if (!row || (byId && row.purpose !== "email-otp" && row.purpose !== "totp")) invalid();
  if (row.digest) {
    const hash = await digest(env, "otp", row.subject, row.challengeId, code);
    if (!constantTimeEqual(hash, row.digest)) invalid();
  }
  return row;
}

export async function consume(env: Env, row: Challenge) {
  const result = await env.DB.prepare("DELETE FROM sb_challenge WHERE challengeId=? AND expires>?")
    .bind(row.challengeId, Date.now()).run();
  if (!result.meta.changes) invalid();
}
