import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import {accountAppearance} from "./account-appearance.mjs";

test("three devices share preset IDs, preserve concurrent independent choices and reject stale edits", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE user(id TEXT PRIMARY KEY);INSERT INTO user VALUES('A'),('B');");
  sql.exec(readFileSync(new URL("./migrations/0032_account_appearance.sql",import.meta.url),"utf8"));
  const db = {prepare(text) {
    const stmt=sql.prepare(text);
    return {bind:(...args)=>({first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})})};
  }};
  const read = async (owner="A") => (await accountAppearance(db,owner,{action:"appearance.read"})).json();
  const save = (from,field,value,owner="A") => accountAppearance(db,owner,{action:"appearance.save",owner:from.owner,field,value,revision:from[field+"Revision"]});
  const desktop=await read(), phone=await read();
  assert.equal((await save(desktop,"home","JP:gassho")).status,200);
  assert.equal((await save(phone,"mascot","animal-cat")).status,200);
  const web=await read();
  assert.equal(web.home,"JP:gassho");
  assert.equal(web.mascot,"animal-cat");
  assert.equal((await save(phone,"home","JP:machiya")).status,409);
  assert.equal((await save(web,"home","JP:machiya","B")).status,409);
  assert.equal((await save(web,"mascot","data:image/png;base64,AAAA")).status,400);
  assert.equal((await save(web,"home","https://example.test/avatar.png")).status,400);
  assert.equal((await save(web,"mascot","animal-dog")).status,200);
  assert.equal((await read()).mascot,"animal-dog");
  assert.equal((await read("B")).mascot,"");
  assert.equal((await save(web,"home","")).status,200);
  assert.equal((await read()).home,"");
  sql.exec("DELETE FROM user WHERE id='A'");
  assert.equal(sql.prepare("SELECT count(*) AS n FROM account_appearance").get().n,0);
  sql.close();
});
