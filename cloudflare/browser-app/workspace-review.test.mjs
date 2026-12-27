import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {authorize,vault} from "./auth.mjs";
import {fixtureBindings} from "./session-fixture.mjs";
import {reviewTransaction} from "./workspace-review.mjs";
import {digest} from "./notes.mjs";
import {REVIEW_PATH} from "../../shared/workspace-review.ts";

const origin = "https://app.startupbot.ai";
test("web and mobile read the same revisions while sessions and accounts remain separate", async () => {
  let id = "one", signOut = false;
  const bindings = fixtureBindings();
  const data = new Map();
  function workspaceReview(owner, change) {
    const storage = {transaction: async run => run({
      get: key => data.get(owner + key),
      put: (key, value) => data.set(owner + key, value),
    })};
    if (signOut) id = "two";
    return reviewTransaction(storage, change);
  }
  const env = {
    MUTATE:{limit:()=>({success:true})},
    WORKSPACES:{...bindings, get:name=>({...bindings.get(name), workspaceReview(target, change) {
      assert.equal(name, target);
      return workspaceReview(target, change);
    }})},
    WEB_SECRET:randomBytes(32).toString("base64"),
    ACCOUNTS:{fetch:async()=>Response.json({user:{id,emailVerified:true,email:id+"@example.test"}})},
  };
  async function session(temporary = false) {
    const sid = crypto.randomUUID();
    const res = await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",{token:"fixture",id:sid,userId:id,temporary},900);
    const cookie = res.headers.get("set-cookie").split(";")[0];
    return (body, identity = sid, query = "", from = origin) => authorize(new Request(origin + REVIEW_PATH + query, {
      headers:{cookie,"x-startupbot-session":identity,origin:from,"content-type":"application/json"},
      ...(body && {method:"POST",body:JSON.stringify(body)}),
    }),env);
  }
  const web = await session();
  assert.equal((await web(undefined,"")).status,403);
  assert.equal((await web(undefined,"stale")).status,401);
  assert.equal((await web(undefined,undefined,"?account=other")).status,400);
  assert.equal((await (await session(true))()).status,403);
  assert.equal(data.size,0);
  const first = await web();
  assert.match(first.headers.get("cache-control"), /no-store/);
  const initial = await first.json();
  const note = {id:crypto.randomUUID(),text:"Đổi màu",done:false};
  const change = {...initial,pins:[{key:"folder:QA",label:"QA"}],notes:[note]};
  assert.equal((await web(change,undefined,"","https://other.example")).status,403);
  assert.equal((await web({...change,owner:"different"})).status,422);
  const saved = await (await web(change)).json();
  assert.notEqual(initial.revision,saved.revision);
  const owner = await digest("startupbot-web-v1/one");
  const mobile = await workspaceReview(owner);
  assert.deepEqual(mobile.review,saved);
  const updated = await workspaceReview(owner,{...saved,notes:[{...note,done:true}]});
  assert.equal((await web(saved)).status,409);
  assert.deepEqual(await (await web()).json(),updated.review);
  signOut = true;
  assert.equal((await web()).status,401);
  signOut = false;
  assert.deepEqual((await (await (await session())()).json()).notes,[]);
});

import {sqlite} from "./sqlite.mjs";
import {DatabaseSync} from "node:sqlite";
import {webToday} from "./today.mjs";
test("Today reads actual browser answers and respects task removal without claiming external actions",async t=>{
  const db = sqlite();
  t.after(()=>db.close());
  const app = db.start("private-workspace");
  const get = path => app.handle(new URL("/api/"+path,origin),"GET",{});
  assert.equal((await get("today?since=-1")).status,400);
  const today = async () => (await get("today?since=0")).json();
  assert.deepEqual((await today()).lines,[]);
  const {bots:[bot]} = await (await get("bots")).json();
  const base = "/api/bots/"+bot.id;
  const run = (path,data) => app.handle(new URL(base+path,origin),"POST",data,async()=>"Edited headline");
  const {prepared:threadId} = await (await run("/tasks",{title:"QA"})).json();
  assert.equal((await run("/messages",{threadId,text:"check",sendId:crypto.randomUUID()})).status,200);
  const result = await today();
  assert.equal(result.lines.length,1);
  assert.equal(result.lines[0].title,"Edited headline");
  assert.equal(result.lines[0].threadId,threadId);
  assert.equal(result.minutesSaved,0);
  assert.deepEqual(result.needsYou,[]);
  assert.ok((await run("/tasks/"+threadId,{archivedAt:Date.now()})).ok);
  assert.deepEqual((await today()).lines,[]);
  assert.ok((await run("/tasks/"+threadId,{archivedAt:null})).ok);
  assert.deepEqual((await today()).lines,result.lines);
  assert.ok((await app.handle(new URL(base+"/tasks/"+threadId,origin),"DELETE",{})).ok);
  assert.deepEqual((await today()).lines,[]);
});

test("Today follows compacted parents without crossing to newer siblings or fresh conversations",async t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec("CREATE TABLE agents(id TEXT,data TEXT); CREATE TABLE messages(seq INTEGER PRIMARY KEY,thread TEXT,data TEXT); CREATE TABLE routines(id TEXT)");
  const sql=(query,...params)=>db.prepare(query).all(...params);
  const titles=async()=> (await webToday(new URL("/api/today?since=0",origin),sql,1000).json()).lines.map(line=>line.title);
  const task = (webLeaf,archivedAt) => {
    db.exec("DELETE FROM agents");
    db.prepare("INSERT INTO agents VALUES ('owner',?)").run(JSON.stringify({archivedAt,tasks:[{threadId:"first",webLeaf}]}));
  };
  const insert=(id,parentId,kind="text",fresh=false)=>db.prepare("INSERT INTO messages(thread,data) VALUES ('first',?)")
    .run(JSON.stringify({id,parentId,role:"bot",kind,text:id,at:100,compaction:{fresh}}));
  task();
  insert("selected");
  insert("other");
  insert("summary","selected","compaction");
  insert("again","summary","compaction");
  assert.deepEqual(await titles(),["selected"]);
  insert("new sibling","other");
  task("again");
  assert.deepEqual(await titles(),["selected"]);
  task("other");
  assert.deepEqual(await titles(),["other"]);
  task("again",500);
  assert.deepEqual(await titles(),[]);
  task();
  insert("reset","again","compaction",true);
  assert.deepEqual(await titles(),[]);
});
