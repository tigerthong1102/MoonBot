import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {isShopOwner,registerShopOwner,retireShops} from "./zalo-lifecycle.ts";

test("a deleted owner loses access immediately and retries cleanup without affecting another shop",async()=>{
  const sql=new DatabaseSync(":memory:");
  try {
    sql.exec("CREATE TABLE user(id TEXT PRIMARY KEY,emailVerified INTEGER); INSERT INTO user VALUES('a',1),('b',1),('c',0);");
    sql.exec(readFileSync(new URL("./migrations/0031_zalo_lifecycle.sql",import.meta.url),"utf8"));
    const DB={prepare:(query:string)=>{
      const stmt=sql.prepare(query);
      return {
        all:()=>({results:stmt.all()}),
        bind:(id:string)=>({first:()=>stmt.get(id),run:()=>stmt.run(id)}),
      };
    }} as unknown as D1Database;
    assert.equal(await registerShopOwner(DB,"a"),true);
    assert.equal(await registerShopOwner(DB,"b"),true);
    assert.equal(await registerShopOwner(DB,"c"),false);
    sql.exec("DELETE FROM user WHERE id='a'");
    assert.equal(await isShopOwner(DB,"a"),false);
    assert.equal(await isShopOwner(DB,"b"),true);
    const calls:string[]=[];
    const env={DB,ZALO:{retire:async(id:string)=>{calls.push(id);if(calls.length===1)throw Error("busy");return true;}}};
    await retireShops(env);await retireShops(env);await retireShops(env);
    assert.deepEqual(calls,["a","a"]);
    // An owner on the previous version may have saved only a report template.
    sql.exec("INSERT INTO user VALUES('legacy',1); DELETE FROM user WHERE id='legacy'");
    assert.equal(await registerShopOwner(DB,"legacy"),false);
    await retireShops(env);await retireShops(env);
    assert.deepEqual(calls,["a","a","legacy"]);
    assert.equal(await isShopOwner(DB,"b"),true);
  } finally {sql.close();}
});
