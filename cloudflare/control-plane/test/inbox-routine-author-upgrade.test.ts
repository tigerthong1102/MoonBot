import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { expect, it } from "vitest";

it("attributes existing routine questions only from their receipts and preserves the original peer account", async () => {
  const db = env.MIGRATION_DB;
  const migrations = env.TEST_INBOX_MIGRATIONS;
  const before = migrations.findIndex((migration) => migration.name.startsWith("0027_"));
  expect(before).toBeGreaterThan(0);
  await applyD1Migrations(db, migrations.slice(0, before));

  const account = db.prepare('INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,0,0)');
  await db.batch([
    account.bind("owner", "Owner", "owner@fixture.test"),
    account.bind("peer", "Peer", "peer@fixture.test"),
    db.prepare("INSERT INTO inbox_rooms(id,kind,title,owner,created) VALUES('room','group','Migration fixture','owner',0)"),
    db.prepare("INSERT INTO inbox_members(room,person,state) VALUES('room','peer','active')"),
    db.prepare(`INSERT INTO inbox_routine_questions(id,room,owner,peer,stamp,question,choices,created,expires)
      VALUES('receipt','room','owner','peer','fixture','Pick one','["A","B"]',0,1)`),
    db.prepare("UPDATE inbox_routine_questions SET picked=0 WHERE id='receipt'"),
    db.prepare("INSERT INTO inbox_posts(room,author,nonce,kind,body,created) VALUES('room','owner','human','text','AI Twin · Pick one',0)"),
    db.prepare("INSERT INTO inbox_twin_handles(owner,handle) VALUES('peer','later-name')"),
  ]);
  const revision = db.prepare("SELECT revision FROM inbox_rooms WHERE id='room'");
  const prior = await revision.first<number>("revision");
  await applyD1Migrations(db, migrations);
  expect(await revision.first<number>("revision")).toBeGreaterThan(prior!);
  expect((await db.prepare("SELECT author,bot_name,author_username,twin_handle FROM inbox_posts ORDER BY seq").all()).results).toEqual([
    {author:"owner",bot_name:"AI Twin",author_username:null,twin_handle:null},
    {author:"peer",bot_name:null,author_username:null,twin_handle:null},
    {author:"owner",bot_name:null,author_username:null,twin_handle:null},
  ]);
});
