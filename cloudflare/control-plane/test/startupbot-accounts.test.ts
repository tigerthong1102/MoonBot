import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import accounts from "../../startupbot-accounts/index";

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_STANDALONE_MIGRATIONS); });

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
