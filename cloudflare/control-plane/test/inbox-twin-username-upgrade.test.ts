import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { expect, it } from "vitest";

it("requires newly chosen usernames without reassigning old automatic addresses or changing published attribution", async () => {
  const db = env.MIGRATION_DB, migrations = env.TEST_INBOX_MIGRATIONS;
  const earlier = migrations.findIndex(migration => migration.name.startsWith("0025_"));
  const current = migrations.findIndex(migration => migration.name.startsWith("0028_"));
  expect(earlier).toBeGreaterThan(0);
  expect(current).toBeGreaterThan(earlier);
  await applyD1Migrations(db,migrations.slice(0,earlier));
  const user = (id: string) => db.prepare(
    'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)',
  ).bind(id,"Private display name",id+"@fixture.test",0,0);
  await db.batch([user("automatic"),user("manual"),user("manual-lookalike")]);
  const chosen = "tigerthong", olderManual = "u-0123456789abcdef";
  await db.batch([["manual",chosen],["manual-lookalike",olderManual]].map(([owner,handle]) =>
    db.prepare("INSERT INTO inbox_twin_handles(owner,handle) VALUES(?,?)").bind(owner,handle)));

  await applyD1Migrations(db,migrations.slice(0,current));
  const automatic = "u-fedcba9876543210";
  // The earlier preview allocator had already locked this placeholder on first use.
  await db.prepare("INSERT INTO inbox_twin_handles(owner,handle,automatic) VALUES('automatic',?,0)").bind(automatic).run();
  const stamp = "a".repeat(32);
  await db.prepare("INSERT INTO inbox_rooms(id,kind,title,owner,created) VALUES('legacy-room','group','Fixture','automatic',0)").run();
  await db.prepare("INSERT INTO inbox_group_twins(room,owner,stamp,named) VALUES('legacy-room','automatic',?,1)").bind(stamp).run();
  await db.prepare("INSERT INTO session(id,userId,expiresAt,token,createdAt,updatedAt) VALUES('desktop','automatic',9999999999999,'fixture',0,0)").run();
  await db.prepare(`INSERT INTO inbox_twin_pairings(id,origin,owner,desktop_session,public_key,fingerprint,twin,revision,expires)
    VALUES('pair','https://inbox.example.test','automatic','desktop','fixture','fixture','twin',1,9999999999999)`).run();
  await db.prepare(`INSERT INTO inbox_generated_grants(id,owner,pairing,provider,rooms,expires)
    VALUES('old-grant','automatic','pair','{"delegatedGroup":true}',?,9999999999999)`).bind(JSON.stringify(["legacy-room."+stamp])).run();
  const previousPost = db.prepare("INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username,twin_handle) VALUES('legacy-room','automatic',?,'text','Earlier',0,?,?)");
  await db.batch([previousPost.bind("human",automatic,null),previousPost.bind("twin",null,automatic),previousPost.bind("legacy",null,null)]);

  await applyD1Migrations(db,migrations);
  expect((await db.prepare("SELECT owner,handle FROM inbox_twin_handles ORDER BY owner").all()).results).toEqual([
    {owner:"manual",handle:chosen},{owner:"manual-lookalike",handle:olderManual},
  ]);
  expect(await db.prepare("SELECT handle FROM inbox_retired_twin_usernames").first("handle")).toBe(automatic);
  expect((await db.prepare("SELECT owner FROM inbox_group_twins").all()).results).toEqual([]);
  expect((await db.prepare("SELECT id FROM inbox_twin_pairings").all()).results).toEqual([]);
  expect((await db.prepare("SELECT id FROM inbox_generated_grants").all()).results).toEqual([]);
  expect((await db.prepare("SELECT author_username,twin_handle FROM inbox_posts ORDER BY seq").all()).results).toEqual([
    {author_username:automatic,twin_handle:null},
    {author_username:null,twin_handle:automatic},
    {author_username:null,twin_handle:null},
  ]);

  await db.batch([user("fresh-a"),user("fresh-b")]);
  expect(await db.prepare("SELECT count(*) AS assigned FROM inbox_twin_handles").first("assigned")).toBe(2);
});
