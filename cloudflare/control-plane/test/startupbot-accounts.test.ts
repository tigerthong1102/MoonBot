import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import accounts from "../../startupbot-accounts/index";
import { digest } from "../src/standalone-crypto";

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_STANDALONE_MIGRATIONS); });

it.each([["public-mail-minute", 30], ["public-mail-hour", 300]] as const)(
  "limits signup mail across sources at the shared %s boundary and preserves recovery",
  async (name, maximum) => {
    const recipients: string[] = [];
    const EMAIL = { send: async ({to}: {to:string}) => { recipients.push(to); } } as unknown as Env["EMAIL"];
    const send = async (id: number, reset = false) => {
      const ctx = createExecutionContext();
      const endpoint = reset ? "request-password-reset" : "send-verification-otp";
      const res = await accounts.fetch(new Request(env.BETTER_AUTH_URL + "/api/auth/email-otp/" + endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2." + id },
        body: JSON.stringify({ email: name + "-" + id + "@example.org", ...(!reset && {type:"sign-in"}) }),
      }), { ...env, EMAIL }, ctx);
      await waitOnExecutionContext(ctx);
      return res.status;
    };
    const key = await digest(env, "limit", name, "signup");
    await env.DB.prepare("INSERT OR REPLACE INTO sb_auth_limit VALUES(?,?,?)")
      .bind(key, maximum - 1, Date.now() + 60000).run();
    expect((await Promise.all([send(1), send(2)])).sort()).toEqual([200, 429]);
    expect(recipients).toHaveLength(1);
    expect(await send(3, true)).toBe(200);
    const recovery = await digest(env, "limit", name, "reset");
    expect(await env.DB.prepare("SELECT attempts FROM sb_auth_limit WHERE bucket=?")
      .bind(recovery).first("attempts")).toBe(0);
    await env.DB.prepare("UPDATE sb_auth_limit SET expires=0 WHERE bucket=?").bind(key).run();
    expect(await send(4)).toBe(200);
    expect(recipients).toHaveLength(2);
  },
);

it.each([
  ["en", "Your StartupBot sign-in code", "10 minutes"],
  ["vi", "Mã đăng nhập StartupBot", "10 phút"],
  ["", "Mã đăng nhập StartupBot", "10 phút"],
  ["unsupported", "Mã đăng nhập StartupBot", "10 phút"],
])("sends the StartupBot sign-in message in the selected account language (%s)", async (language, subject, expiry) => {
  const outbox: { subject: string; valid: boolean }[] = [];
  const EMAIL = {
    send: async (mail: { subject: string; text: string; html: string }) => {
      const valid = [mail.text, mail.html].every((part) => part.includes(expiry) && /\b\d{8}\b/.test(part));
      outbox.push({ subject: mail.subject, valid });
    },
  } as unknown as Env["EMAIL"];
  const headers = new Headers({ "Content-Type": "application/json", Origin: env.BETTER_AUTH_URL });
  if (language) headers.set("x-inbox-language", language);
  const ctx = createExecutionContext();
  const response = await accounts.fetch(new Request(env.BETTER_AUTH_URL + "/api/auth/email-otp/send-verification-otp", {
    method: "POST",
    headers,
    body: JSON.stringify({ type: "sign-in", email: `buyer-${language || "default"}@example.org` }),
  }), { ...env, EMAIL }, ctx);
  await waitOnExecutionContext(ctx);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(outbox).toEqual([{ subject, valid: true }]);
});
