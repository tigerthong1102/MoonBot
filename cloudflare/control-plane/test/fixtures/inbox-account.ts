// Modified for StartupBot.
import { env } from "cloudflare:workers";
import { type D1Migration, applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, afterEach, expect } from "vitest";
import worker, { type InboxEnv } from "../../src/personal-inbox-worker";

declare global {
  namespace Cloudflare {
    interface Env {
      INBOX_DB: D1Database;
      TEST_INBOX_MIGRATIONS: D1Migration[];
    }
  }
}
beforeAll(() => applyD1Migrations(env.INBOX_DB, env.TEST_INBOX_MIGRATIONS));
afterEach(async () => {
  await env.INBOX_DB.batch(
    ['"user"', '"verification"', '"rateLimit"', "otp_recipient_rate_limits"].map((table) =>
      env.INBOX_DB.prepare("DELETE FROM " + table),
    ),
  );
});

const origin = "https://inbox.example.test";
const testEnv: InboxEnv = {
  ...env,
  DB: env.INBOX_DB,
  INBOX_PILOT_EMAILS:
    "a@example.test,b@example.test,c@example.test,creator@example.test,member@example.test,owner@example.test,peer@example.test,third@example.test",
  BETTER_AUTH_URL: origin,
  EMAIL_FROM: "service@example.test",
  ASSETS: { fetch: async () => new Response("fixture") },
};
const uuid = () => crypto.randomUUID();

async function call(
  path: string,
  cookie = "",
  data?: unknown,
  overrides: Partial<InboxEnv> = {},
  from = origin,
  language = "en",
  languageSource = "app",
  invite?: string,
) {
  const ctx = createExecutionContext();
  const req = new Request(origin + "/api/" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: {
      cookie,
      origin: from,
      "content-type": "application/json",
      "x-inbox-language": language,
      "x-inbox-language-source": languageSource,
      ...(invite ? { "x-inbox-invite": invite } : {}),
    },
    body: JSON.stringify(data),
  });
  const res = await worker.fetch(req, { ...testEnv, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function login(email: string, invite?: string, chosen?: string | false) {
  let otp = "";
  const emailBinding = {
    send: async (msg: { text: string }) => {
      otp = msg.text.match(/\b\d{8}\b/)![0];
    },
  } as unknown as InboxEnv["EMAIL"];
  expect(
    (
      await call(
        "auth/email-otp/send-verification-otp",
        "",
        { email, type: "sign-in" },
        { EMAIL: emailBinding },
        origin,
        "en",
        "app",
        invite,
      )
    ).status,
  ).toBe(200);
  expect(otp).toHaveLength(8);
  const res = await call("auth/sign-in/email-otp", "", { email, otp }, {}, origin, "en", "app", invite);
  expect(await res.clone().json()).toEqual({ ok: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const me = await call("me", cookie);
  expect(me.status).toBe(200);
  const account = await me.json<{ id: string; email: string; username: string | null; twinHandle: string | null; usernameRequired?: true }>();
  if (account.usernameRequired && chosen !== false) {
    const username = chosen ?? ("fixture-" + account.id.replaceAll("-","").slice(0,12));
    expect((await call("account/twin-username",cookie,{actor:account.id,username})).status).toBe(200);
    return { cookie, ...(await (await call("me",cookie)).json<typeof account>()) };
  }
  return { cookie, ...account };
}

export { origin, testEnv, uuid, call, login };
