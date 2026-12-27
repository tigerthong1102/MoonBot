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

test("desktop partition, mobile account gateway and web proxy share the signed-in record in every direction", async () => {
  const {accountDiscovery} = await import("./discovery.mjs");
  const {sharedAccount} = await import("../../electron/shared-account.mjs");
  const {createControlPlaneClient} = await import("../../electron/control-plane-client.mjs");
  const {proxyDiscovery} = await import("../browser-app/discovery-proxy.mjs");
  const origin = "https://accounts.example.test", token = "synthetic-for-device-tests";
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES('demo');");
    sql.exec(readFileSync(new URL("./migrations/0032_account_appearance.sql",import.meta.url),"utf8"));
    const DB = {prepare(text) {
      const statement = sql.prepare(text);
      return {bind:(...args)=>({first:()=>statement.get(...args),run:()=>({meta:statement.run(...args)})})};
    }};
    const dispatch = (path,body) => {
      assert.equal(path,"/v1/discovery");
      return accountDiscovery({DB},"demo",body);
    };
    const partition = {
      cookies:{get:async () => [{}]},
      fetch: async (url,init) => {
        if (url === origin + "/api/auth/get-session") return Response.json({
          session:{userId:"demo"},user:{id:"demo",email:"demo@example.test",emailVerified:true}
        });
        assert.equal(init.credentials,"include");
        assert.equal(init.headers.Origin,origin);
        return dispatch(new URL(url).pathname,JSON.parse(init.body));
      }
    };
    const desktop = sharedAccount(origin,()=>partition).discovery;
    const gateway = createControlPlaneClient({baseURL:origin,fetchImpl:async (url,init)=>{
      assert.equal(init.headers.get("authorization"),"Bearer "+token);
      return dispatch(new URL(url).pathname,JSON.parse(init.body));
    }});
    const phone = body => gateway.discovery(token,body);
    const web = body => proxyDiscovery((path,input,bearer)=>{
      assert.equal(bearer,token);
      return dispatch(path,input);
    },{token},body,(payload,status=200)=>{assert.equal(status,200); return payload;});
    const read = {action:"appearance.read"};
    const write = (snapshot,field,value)=>({action:"appearance.save",owner:snapshot.owner,field,value,
      revision:snapshot[field+"Revision"]});
    await desktop(write(await desktop(read),"home","JP:machiya"));
    assert.equal((await phone(read)).home,"JP:machiya");
    await phone(write(await phone(read),"mascot","animal-cat-2"));
    assert.equal((await web(read)).mascot,"animal-cat-2");
    await web(write(await web(read),"home","JP:gassho"));
    assert.equal((await desktop(read)).home,"JP:gassho");
    assert.deepEqual(await desktop(read),await phone(read));
    assert.deepEqual(await phone(read),await web(read));
    await web(write(await web(read),"mascot",""));
    assert.equal((await desktop(read)).mascot,"");
    assert.equal((await phone(read)).mascot,"");
  } finally { sql.close(); }
});
