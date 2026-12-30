import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { inviteBinding, joinWrites, expireReferrals, referralProfile } from "../../startupbot-accounts/referrals";

const db = env.DB;
const start = (id: string, email: string) => db.prepare(
  "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,'',?,1,datetime('now'),datetime('now'))"
).bind(id, email);

beforeAll(async () => {
  await applyD1Migrations(db, env.TEST_STANDALONE_MIGRATIONS);
});

beforeEach(async () => {
  await start("inviter", "sender@gmail.com").run();
});

async function create(buyer: string, email: string, ref: string, first = ref) {
  const req = new Request(env.BETTER_AUTH_URL, { headers: { "cf-connecting-ip": "192.0.2.2" } });
  await db.batch([start(buyer,email), ...await joinWrites(env, req, buyer, email, ref, await inviteBinding(env, first))]);
  return referralProfile(env,buyer);
}

it("issues one stable uppercase code per account and reserves retired codes", async () => {
  const { code } = await referralProfile(env,"inviter");
  expect(code).toMatch(/^[A-HJ-NP-Z][A-HJ-NP-Z2-9]{8}[2-9]$/);
  expect((await referralProfile(env,"inviter")).code).toBe(code);
  await expect(db.prepare("INSERT INTO sb_friend_codes(code) VALUES(?)").bind(code).run()).rejects.toThrow();
  await expect(db.prepare("UPDATE sb_friend_codes SET code=NULL WHERE code=?").bind(code).run()).rejects.toThrow();
  await db.prepare("DELETE FROM user WHERE id='inviter'").run();
  await expect(db.prepare("INSERT INTO sb_friend_codes(code) VALUES(?)").bind(code).run()).rejects.toThrow();
  await start("inviter","sender@gmail.com").run();
  expect((await referralProfile(env,"inviter")).code).not.toBe(code);
});

it("keeps distinct candidates behind a shared gateway and expires the network signal", async () => {
  const {code} = await referralProfile(env,"inviter");
  for (let i=0;i<4;i++) {
    const profile = await create("buyer"+i, "buyer"+i+"@example.test", code);
    expect(profile.invitedBy).toBe(code);
    expect(profile.review).toBe(i===3);
    expect(profile.code).not.toBe(code);
  }
  expect(await db.prepare("SELECT count(DISTINCT code) n FROM sb_friend_codes WHERE owner IS NOT NULL").first("n")).toBe(5);
  await db.prepare("UPDATE sb_friend_joins SET joined=0").run();
  await expireReferrals(db);
  expect(await db.prepare("SELECT count(network) n FROM sb_friend_joins").first("n")).toBe(0);
});

it("denies alias farming, code replacement and retired codes without denying registration", async () => {
  const {code} = await referralProfile(env,"inviter");
  await start("organic", "original@gmail.com").run();
  expect((await create("duplicate","or.iginal+1@googlemail.com",code)).invitedBy).toBeNull();
  const other = (await create("other","other@example.test",code)).code;
  expect((await create("self","s.ender+me@googlemail.com",code)).invitedBy).toBeNull();
  expect((await create("switch","switch@example.test",other,code)).invitedBy).toBeNull();
  expect((await create("invalid","invalid@example.test","z".repeat(24))).invitedBy).toBeNull();
  expect((await create("one","friend@gmail.com",code)).invitedBy).toBe(code);
  expect((await create("two","fr.iend+2@gmail.com",other)).invitedBy).toBeNull();
  await db.prepare("DELETE FROM user WHERE id='one'").run();
  expect((await create("three","friend@gmail.com",other)).invitedBy).toBeNull();
  await db.prepare("DELETE FROM user WHERE id='inviter'").run();
  expect((await create("late","late@example.test",code)).invitedBy).toBeNull();
  expect(await db.prepare("SELECT owner FROM sb_friend_codes WHERE code=?").bind(code).first()).toEqual({owner:null});
});
