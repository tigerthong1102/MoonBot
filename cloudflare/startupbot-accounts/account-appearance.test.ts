import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import {ANIMAL_BODY_IDS, ANIMAL_SPECIES} from "../../packages/phone-protocol/src/animal-bodies.ts";
import catalog from "../../public/animals/catalog.json" with { type:"json" };
import {accountAppearance} from "./account-appearance.mjs";

function appearanceFixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON;CREATE TABLE user(id TEXT PRIMARY KEY);INSERT INTO user VALUES('A'),('B');");
  sql.exec(readFileSync(new URL("./migrations/0034_account_appearance.sql",import.meta.url),"utf8"));
  const db = {prepare(text) {
    const stmt=sql.prepare(text);
    return {bind:(...args)=>({first:()=>stmt.get(...args),run:()=>({meta:stmt.run(...args)})})};
  }};
  const read = async (owner="A") => (await accountAppearance(db,owner,{action:"appearance.read"})).json();
  const save = (from,field,value,owner="A") => accountAppearance(db,owner,{action:"appearance.save",owner:from.owner,field,value,revision:from[field+"Revision"]});
  return {sql,read,save};
}

test("three devices share preset IDs, preserve concurrent independent choices and reject stale edits", async t => {
  const {sql,read,save} = appearanceFixture();
  t.after(() => sql.close());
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
});

test("all gallery choices round-trip, including color variants without a separate PNG", async t => {
  assert.deepEqual(new Set(catalog.animals.map(a => a.key)),new Set(ANIMAL_SPECIES));
  const {sql,read,save} = appearanceFixture();
  t.after(() => sql.close());
  let current = await read();
  const other = await read("B");
  assert.equal((await save(current,"mascot","animal-panda-3","B")).status,409);
  for (const id of ANIMAL_BODY_IDS) {
    const response = await save(current,"mascot",id);
    assert.equal(response.status,200,id);
    const saved = await response.json();
    assert.equal(saved.mascot,id);
    assert.notEqual(saved.mascotRevision,current.mascotRevision);
    current = await read();
    assert.deepEqual(current,saved);
  }
  for (const id of ["animal-panda-4","animal-panda-2-3","animal-unknown-2","animal-fox-3 ",null]) {
    assert.equal((await save(current,"mascot",id)).status,400);
  }
  assert.deepEqual(await read(),current);
  const stale = current;
  assert.equal((await save(current,"mascot","")).status,200);
  const cleared = await read();
  assert.equal(cleared.mascot,"");
  assert.equal((await save(stale,"mascot","animal-fox-3")).status,409);
  assert.deepEqual(await read(),cleared);
  assert.deepEqual(await read("B"),other);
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
    sql.exec(readFileSync(new URL("./migrations/0034_account_appearance.sql",import.meta.url),"utf8"));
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
    await phone(write(await phone(read),"mascot","animal-panda-3"));
    assert.equal((await web(read)).mascot,"animal-panda-3");
    await web(write(await web(read),"home","JP:gassho"));
    assert.equal((await desktop(read)).home,"JP:gassho");
    assert.deepEqual(await desktop(read),await phone(read));
    assert.deepEqual(await phone(read),await web(read));
    await web(write(await web(read),"mascot",""));
    assert.equal((await desktop(read)).mascot,"");
    assert.equal((await phone(read)).mascot,"");
  } finally { sql.close(); }
});
