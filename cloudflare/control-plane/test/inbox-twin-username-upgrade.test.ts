import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { expect, it } from "vitest";

it("backfills only missing usernames, preserves explicit claims, and creates future defaults with the account", async () => {
  const db = env.MIGRATION_DB, migrations = env.TEST_INBOX_MIGRATIONS;
  const handoff = migrations.findIndex(migration => migration.name.startsWith("0025_"));
  expect(handoff).toBeGreaterThan(0);
  await applyD1Migrations(db, migrations.slice(0,handoff));
  const user = (id: string) => db.prepare(
    'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)',
  ).bind(id,"Private display name",id+"@fixture.test",0,0);
  await db.batch([user("legacy"),user("chosen")]);
  await db.prepare("INSERT INTO inbox_twin_handles(owner,handle) VALUES('chosen','tigerthong')").run();

  const authorMigration = migrations.findIndex(migration => migration.name.startsWith("0026_"));
  expect(authorMigration).toBeGreaterThan(handoff);
  await applyD1Migrations(db,migrations.slice(0,authorMigration));
  await db.prepare("INSERT INTO inbox_rooms(id,kind,title,owner,created) VALUES('legacy-room','group','Fixture','chosen',0)").run();
  await db.prepare("INSERT INTO inbox_posts(room,author,nonce,kind,body,created) VALUES('legacy-room','chosen','old','text','Old message',0)").run();
  await applyD1Migrations(db,migrations);
  expect(await db.prepare("SELECT author_username,twin_handle FROM inbox_posts WHERE nonce='old'").first())
    .toEqual({author_username:null,twin_handle:null});
  const handles = () => db.prepare("SELECT owner,handle,automatic FROM inbox_twin_handles ORDER BY owner").all();
  const original = (await handles()).results;
  expect(original).toEqual([
    { owner:"chosen",handle:"tigerthong",automatic:0 },
    { owner:"legacy",handle:expect.stringMatching(/^u-[a-f0-9]{16,28}$/),automatic:1 },
  ]);

  await db.batch([user("new-a"),user("new-b")]);
  const current = (await handles()).results;
  expect(current.slice(0,2)).toEqual(original);
  expect(new Set(current.map(row => row.handle)).size).toBe(4);
  expect(current.slice(2)).toEqual([
    { owner:"new-a",handle:expect.stringMatching(/^u-[a-f0-9]{16,28}$/),automatic:1 },
    { owner:"new-b",handle:expect.stringMatching(/^u-[a-f0-9]{16,28}$/),automatic:1 },
  ]);
  expect((await db.prepare("SELECT owner FROM inbox_group_twins").all()).results).toEqual([]);
  expect((await db.prepare("SELECT owner FROM inbox_generated_grants").all()).results).toEqual([]);
});
