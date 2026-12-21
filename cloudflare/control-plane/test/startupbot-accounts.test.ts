import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import accounts from "../../startupbot-accounts/index";
import { refreshBrief } from "../../startupbot-accounts/discovery.mjs";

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

it("runs the discovery rollup on D1 and only reports groups with ten participating accounts", async () => {
  const db = env.DB;
  const today = Math.floor(Date.now() / 86_400_000);
  const account = db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)');
  const participant = db.prepare(
    "INSERT INTO discovery_preferences(owner,revision,consent_day,settings,signals,measured,market) VALUES(?,?,?,?,?,?,?)",
  );
  const activity = { [today]: 1 };
  await db.batch(Array.from({ length: 11 }, (_, i) => {
    const owner = "discovery-" + i;
    const measured = {
      "$model.openai": activity, "$skill.coding": activity, coding: activity,
      ...(i < 9 ? { "$model.other": activity } : {}),
    };
    return [
      account.bind(owner, owner, owner + "@example.test", Date.now(), Date.now()),
      participant.bind(owner, "1", today, JSON.stringify({ enabled: true, measure: i < 10 }),
        JSON.stringify({ "$q.sale": activity }), JSON.stringify(measured), "BR"),
    ];
  }).flat());
  await refreshBrief(db);
  const rows = await db.prepare("SELECT dimension,label,accounts FROM discovery_metrics ORDER BY dimension,label").all();
  expect(rows.results).toEqual([
    { dimension: "markets", label: "BR / coding", accounts: 10 },
    { dimension: "models", label: "openai", accounts: 10 },
    { dimension: "skills", label: "coding", accounts: 10 },
  ]);
});

it("only serves the active official pin in the requested edition on D1", async () => {
  const href = "https://blog.startupbot.ai/vi/blog/thu-nghiem/";
  const get = async (lang: string) => {
    const ctx = createExecutionContext();
    const response = await accounts.fetch(new Request(env.BETTER_AUTH_URL + "/v1/discovery/pin?lang=" + lang), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(200);
    return response.json();
  };
  await env.DB.prepare("INSERT INTO discovery_pin VALUES(1,?,unixepoch()+3600)")
    .bind(JSON.stringify({ vi: href, en: href, fr: "https://outside.example/fr/blog/article/" })).run();
  expect(await get("vi")).toEqual({ href });
  for (const lang of ["en", "fr", "ar", "invalid"]) expect(await get(lang)).toEqual({ href: null });
  await env.DB.prepare("UPDATE discovery_pin SET expires=unixepoch()").run();
  expect(await get("vi")).toEqual({ href: null });
});
