import { HTTPError, json, readBoundedJSON } from "../control-plane/src/http";
import { constantTimeEqual, digest, generateRandomString, z } from "../control-plane/src/standalone-crypto";
import { cleanup, invalid, limit } from "./challenge";

const payload = z.object({
  proof: z.string().regex(/^[0-9a-f]{64}$/),
  otp: z.string().regex(/^\d{8}$/).optional(),
}).strict();

// This verifies intent for one gateway receipt. It never creates an issuer
// session, changes a factor or grants access on the strength of an email code.
export async function deletionCode(req: Request, env: Env, ctx: ExecutionContext,
  id: string, email: string, session: string) {
  const parsed = payload.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const { proof, otp } = parsed.data;
  const subject = await digest(env, "deletion", id, session, email);
  const receipt = await digest(env, "deletion-receipt", subject, proof);
  await limit(env, "deletion-requests", id, 15, 300_000);
  ctx.waitUntil(cleanup(env));
  if (new URL(req.url).pathname.endsWith("/request-code")) {
    if (otp !== undefined) throw new HTTPError(400, "invalid_request");
    await limit(env, "deletion-send", id, 1);
    await limit(env, "deletion-mail", id, 3, 900_000);
    const code = generateRandomString(8, "0-9");
    const hash = await digest(env, "deletion-code", receipt, code);
    await env.DB.prepare(`INSERT OR REPLACE INTO sb_challenge
      (subject,challengeId,purpose,email,digest,expires) VALUES (?,?,'deletion',?,?,?)`)
      .bind(subject, receipt, email, hash, Date.now() + 300_000).run();
    const text = "Mã xác nhận yêu cầu xóa tài khoản StartupBot của bạn là " + code +
      ". Mã hết hạn sau 5 phút. Không chia sẻ mã. Nếu bạn không yêu cầu xóa, hãy kiểm tra các phiên đăng nhập." +
      "\n\nThis code confirms an account deletion request. It expires in 5 minutes. Do not share it. If you did not request deletion, review your active sessions.";
    try {
      await env.EMAIL.send({ to:email, from:{email:env.EMAIL_FROM, name:"StartupBot"},
        subject:"StartupBot · Xác nhận yêu cầu xóa tài khoản / Confirm account deletion request",
        text, html:"<p>" + text.replace("\n\n", "</p><p>") + "</p>" });
    } catch {
      await env.DB.prepare("DELETE FROM sb_challenge WHERE challengeId=? AND digest=?").bind(receipt, hash).run();
      throw new HTTPError(503, "mail_unavailable");
    }
    return json({ sent:true });
  }
  if (!otp) throw new HTTPError(400, "invalid_request");
  const row = await env.DB.prepare(`UPDATE sb_challenge SET attempts=attempts+1
    WHERE subject=? AND challengeId=? AND purpose='deletion' AND expires>? AND attempts<5 RETURNING digest`)
    .bind(subject, receipt, Date.now()).first<{digest:string}>();
  if (!row || !constantTimeEqual(row.digest, await digest(env, "deletion-code", receipt, otp))) invalid();
  const take = await env.DB.prepare(`DELETE FROM sb_challenge WHERE challengeId=? AND digest=? AND expires>?
    AND EXISTS(SELECT 1 FROM session WHERE id=? AND userId=?)`)
    .bind(receipt, row.digest, Date.now(), session, id).run();
  if (take.meta.changes !== 1) invalid();
  return json({ verified:true, proof, id, email });
}
