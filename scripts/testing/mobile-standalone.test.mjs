import { readFileSync } from "node:fs";
import { once } from "node:events";
import { pilotServer } from "../../apps/ai-pilot/server.mjs";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invite } from "../../apps/ai-pilot/accounts.mjs";
import { digest, Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, cookie, thread;
const message = (extra = {}) => ({ account:"alice", id:randomUUID(), thread, prompt:"Xin chào", save:true, ...extra });
beforeEach(async () => {
  f = await startMobileFixture();
  f.grant("alice");
  cookie = await f.login("alice");
  thread = randomUUID();
});
afterEach(async () => f.close());

it("syncs account chat both ways and persists a computer notice while the desktop is offline", async () => {
  f.settings.mobileAccountChat = true;
  const accountToken = [...f.tokens.keys()][0];
  const desktopLogin = {client:"desktop-account", account:"alice", email:"alice@example.test"};
  const headers = {authorization:"Bearer " + accountToken};
  const denied = await f.call("/login", null, {...desktopLogin, account:"other"}, {headers});
  expect(denied.status).toBe(401);
  const login = await f.call("/login", null, desktopLogin, {headers});
  expect(login.status).toBe(200);
  const desktop = login.headers.get("set-cookie").split(";")[0];
  const mobile = cookie, scope = {account:"alice",thread};
  const ready = await (await f.call("/sync", desktop, scope)).json();
  const request = message({prompt:"Mở Excel", language:"vi"});
  const sent = await f.call("/send", mobile, request);
  expect(await sent.text()).toContain("Việc này cần có máy tính.");
  const changed = await (await f.call("/sync",desktop,{...scope,revision:ready.revision})).json();
  expect(changed.turns).toMatchObject([{id:request.id,prompt:"Mở Excel",state:"computer_needed"}]);
  expect((await (await f.call("/sync",desktop,{...scope,revision:changed.revision})).json()).unchanged).toBe(true);
  await (await f.call("/send", desktop, message({prompt:"Xin chào"}))).text();
  expect((await (await f.call("/sync",mobile,scope)).json()).turns.map(t=>t.prompt)).toEqual(["Mở Excel","Xin chào"]);
  await (await f.call("/send",mobile,request)).text();
  expect((await (await f.call("/sync",mobile,scope)).json()).turns).toHaveLength(2);
  expect((await f.call("/sync",await f.login("bob"),scope)).status).toBe(409);
});

it("issues only a gateway cookie for browser device login and checks the verified email", async () => {
  const email = "alice@example.test", secret = "a".repeat(64), code = "12AB34CD56";
  const token = [...f.tokens.keys()][0];
  f.behavior.device = () => Response.json({ token:"raw" }, { headers:{ "set-auth-token":token } });
  const settings = await f.call("/account-security", null, null, { redirect:"manual" });
  expect(settings.headers.get("location")).toBe(f.settings.accountOrigin + "/account");
  const wrong = await f.call("/device/poll", null, { email:"bob@example.test", code, secret });
  expect(wrong.status).toBe(401);
  expect(wrong.headers.get("set-cookie")).toBeNull();
  const success = await f.call("/device/poll", null, { email, code, secret });
  expect(await success.json()).toEqual({ ok:true });
  expect(success.headers.get("set-auth-token")).toBeNull();
  expect(success.headers.get("set-cookie")).toContain("HttpOnly");
});

it("retries a dropped approval response without reissuing a cookie or restoring a revoked session", async () => {
  const grant = { email:"alice@example.test", secret:"d".repeat(64), code:"12AB34CD56" };
  const token = [...f.tokens.keys()][0];
  f.behavior.device = () => Response.json({}, { headers:{"set-auth-token":token} });
  const poll = () => f.call("/device/poll", null, grant);
  const count = () => f.ledger.db.prepare("SELECT COUNT(*) AS n FROM mobile_sessions").get().n;
  const before = count();
  const cookie = (await poll()).headers.get("set-cookie").split(";")[0];
  expect((await poll()).headers.get("set-cookie").split(";")[0]).toBe(cookie);
  expect(count()).toBe(before + 1);
  expect((await f.call("/device/poll", null, {...grant,client:"companion"})).status).toBe(410);
  const hash = digest(cookie.split("=")[1]);
  f.ledger.db.prepare("INSERT INTO mobile_pending_logout(session) VALUES(?)").run(hash);
  expect((await poll()).status).toBe(410);
  f.ledger.db.prepare("DELETE FROM mobile_sessions WHERE handle=?").run(hash);
  expect((await poll()).status).toBe(410);
  expect(count()).toBe(before);
});

it("enters chat with an email code, requires a verified account and invalidates the bearer on logout", async () => {
  expect((await f.call("/threads")).status).toBe(401);
  expect((await f.call("/threads", cookie)).status).toBe(200);
  expect((await f.call("/login", null, { email:"alice@example.test", otp:"12345678" })).status).toBe(401);
  const member = [...f.tokens.values()][0];
  member.emailVerified = false;
  expect((await f.call("/threads", cookie)).status).toBe(401);
  member.emailVerified = true;
  expect((await f.call("/logout", cookie, {})).status).toBe(200);
  expect(f.tokens.size).toBe(0);
  expect((await f.call("/threads", cookie)).status).toBe(401);
});

it("preserves authentication during an account service outage", async () => {
  f.behavior.authOffline = true;
  expect((await f.call("/threads", cookie)).status).toBe(503);
  f.behavior.authOffline = false;
  expect((await f.call("/threads", cookie)).status).toBe(200);
});

it("requires explicit saving, same-origin requests and funded entitlement before inference", async () => {
  const newcomer = await f.login("newuser");
  expect((await f.call("/send", newcomer, message({ account:"newuser" }))).status).toBe(402);
  expect((await f.call("/send", cookie, message({ save:false }))).status).toBe(400);
  expect((await f.call("/send", cookie, message(), { headers:{ origin:"https://other.example.test" } })).status).toBe(403);
  expect(f.generations).toHaveLength(0);
});

it("delivers the first delta before completion, settles once, restores history and cascades deletion", async () => {
  f.behavior.delay = 200;
  const body = message();
  const response = await f.call("/send", cookie, body);
  expect(response.status).toBe(200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toContain("Xin ");
  expect(f.ledger.db.prepare("SELECT state FROM requests WHERE id=?").get(body.id).state).toBe("held");
  let stream = "";
  for (;;) { const part = await reader.read(); if (part.done) break; stream += part.value; }
  expect(stream).toContain('"state":"complete"');
  expect((await f.call("/send", cookie, body)).status).toBe(409);
  expect(f.generations).toHaveLength(1);
  const second = await f.login("alice");
  const scope = { account:"alice", thread };
  expect((await (await f.call("/history", second, scope)).json()).turns[0]).toMatchObject({ answer:"Xin chào", state:"complete" });
  expect((await f.call("/rename", second, { ...scope, title:"Tài liệu" })).status).toBe(200);
  expect((await (await f.call("/threads", cookie)).json()).threads[0].title).toBe("Tài liệu");
  expect((await f.call("/delete", second, scope)).status).toBe(200);
  expect((await f.call("/history", cookie, scope)).status).toBe(404);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM mobile_turns").get().n).toBe(0);
});

it("isolates account switches and never puts other conversations or device credentials into the prompt", async () => {
  await (await f.call("/send", cookie, message({ prompt:"thread one private" }))).text();
  const bob = await f.login("bob");
  for (const op of ["history", "delete", "rename"]) {
    expect((await f.call("/" + op, bob, { account:"bob", thread, title:"X" })).status).toBe(404);
    expect((await f.call("/" + op, bob, { account:"alice", thread })).status).toBe(409);
  }
  expect((await (await f.call("/threads", bob)).json()).threads).toEqual([]);
  await (await f.call("/send", cookie, message({ thread:randomUUID() }))).text();
  const upstream = f.generations.at(-1);
  expect(upstream.tools).toBeUndefined();
  expect(JSON.stringify(upstream)).not.toContain("thread one private");
  expect(JSON.stringify(upstream)).not.toContain(cookie);
});

it("directs desktop work to pairing without enqueueing, charging or claiming completion", async () => {
  for (const options of [{ prompt:"Mở MISA trên máy tính và đối chiếu sổ sách." }, { runtime:"desktop" }]) {
    const res = await f.call("/send", cookie, message(options));
    expect((await res.json()).error.code).toBe("desktop_required");
  }
  expect(f.generations).toHaveLength(0);
});

it("commits the refund and turn cleanup before the failing HTTP handler can touch a replacement", async () => {
  const body = message();
  const balance = f.ledger.summary("alice").purchased;
  const snapshot = f.dir + "/after-unsent.sqlite";
  const managementKey = f.settings.managementKey;
  f.settings.managementKey = "";
  const originalTx = f.ledger.tx.bind(f.ledger);
  let captured = false;
  f.ledger.tx = work => {
    const result = originalTx(work);
    if (!captured && f.ledger.db.prepare("SELECT 1 FROM requests WHERE id=? AND state='retryable'").get(body.id)) {
      captured = true;
      f.ledger.db.prepare("VACUUM INTO ?").run(snapshot);
      originalTx(() => {
        f.ledger.db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run("alice",thread,"replacement",Date.now());
        f.ledger.db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,state,created) VALUES (?,?,?,?,'running',?)")
          .run("alice",thread,body.id,body.prompt,Date.now());
      });
    }
    return result;
  };
  try { expect((await f.call("/send",cookie,body)).status).toBe(503); }
  finally { f.ledger.tx = originalTx; f.settings.managementKey = managementKey; }
  expect(captured).toBe(true);
  expect(f.ledger.db.prepare("SELECT state FROM mobile_turns WHERE id=?").get(body.id).state).toBe("running");
  const recovered = new Ledger(snapshot);
  const server = pilotServer(recovered,f.settings,f.http);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    expect(recovered.summary("alice").purchased).toBe(balance);
    expect(recovered.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(body.id)).toEqual({state:"retryable",cost:0});
    expect(recovered.db.prepare("SELECT id FROM mobile_turns WHERE id=?").get(body.id)).toBeUndefined();
    expect(f.generations).toHaveLength(0);
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/mobile/send",{
      method:"POST",headers:{cookie,origin:f.settings.mobileOrigin,"content-type":"application/json"},body:JSON.stringify(body),
    });
    expect(await response.text()).toContain('"state":"complete"');
    expect(recovered.summary("alice").purchased).toBe(balance - 100);
    expect(f.generations).toHaveLength(1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    recovered.db.close();
  }
});

it("recovers expired pre-dispatch holds once and fences the suspended worker before inference", async () => {
  const body = message();
  const original = f.ledger.summary("alice").purchased;
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  f.behavior.beforeKey = async () => { paused.resolve(); await resume.promise; };
  const first = f.call("/send",cookie,body);
  await paused.promise;
  const snapshot = f.dir + "/crash.sqlite";
  f.ledger.db.prepare("VACUUM INTO ?").run(snapshot);
  const crashed = new Ledger(snapshot), second = new Ledger(f.file);
  try {
    for (const other of [crashed, second]) {
      expect(other.summary("alice").purchased).toBeLessThan(original);
      expect(other.recoverPreparing("alice",body.id)).toBe(false);
      other.db.prepare("UPDATE inference_attempts SET expires=0 WHERE id=?").run(body.id);
      expect(other.recoverPreparing("alice",body.id)).toBe(true);
      expect(other.recoverPreparing("alice",body.id)).toBe(false);
      expect(other.summary("alice").purchased).toBe(original);
      expect(other.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(body.id)).toMatchObject({state:"retryable",cost:0});
      expect(other.db.prepare("SELECT id FROM mobile_turns WHERE id=?").get(body.id)).toBeUndefined();
      expect(other.db.prepare("SELECT id FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread)).toBeUndefined();
      expect(other.db.prepare("SELECT id FROM active_requests WHERE id=?").get(body.id)).toBeUndefined();
    }
    expect(f.generations).toHaveLength(0);
    expect((await f.call("/send",cookie,body)).status).toBe(503);
    expect(f.behavior.keyCalls).toBe(1);
    resume.resolve();
    expect((await first).status).toBe(409);
    expect(f.generations).toHaveLength(0);
    expect(await (await f.call("/send",cookie,body)).text()).toContain('"state":"complete"');
    expect(f.generations).toHaveLength(1);
    expect(f.ledger.summary("alice").purchased).toBe(original - 100);
  } finally {
    resume.resolve();
    crashed.db.close();
    second.db.close();
    await first;
  }
});

it("preserves a renamed thread when recovering its expired first turn", async () => {
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  try {
    await entered.promise;
    expect((await f.call("/rename",cookie,{account:"alice",thread:body.thread,title:"Keep this title"})).status).toBe(200);
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
    expect(f.ledger.db.prepare("SELECT title FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread))
      .toEqual({title:"Keep this title"});
    expect(f.ledger.db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND id=?").get("alice",body.id)).toBeUndefined();
  } finally {
    release.resolve();
    await first;
  }
});

it("keeps a renamed thread when its original worker releases an expired hold", async () => {
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  try {
    await entered.promise;
    expect((await f.call("/rename",cookie,{account:"alice",thread:body.thread,title:"Keep this title"})).status).toBe(200);
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    release.resolve();
    expect((await first).status).toBe(409);
    expect(f.ledger.db.prepare("SELECT title FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread))
      .toEqual({title:"Keep this title"});
  } finally {
    release.resolve();
    await first;
  }
});

it("keeps a native task preference when recovering an expired first turn", async () => {
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  try {
    await entered.promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"deny"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    const pinned = await fetch(f.url + "/api/bots/" + bot.id + "/tasks/" + body.thread,{
      method:"PATCH",headers,body:JSON.stringify({pinned:true}),
    });
    expect(pinned.status).toBe(200);
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
    expect(f.ledger.db.prepare("SELECT id FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread)).toEqual({id:body.thread});
    expect(JSON.parse(f.ledger.db.prepare("SELECT value FROM mobile_native_task_preferences WHERE owner=? AND thread=?").get("alice",body.thread).value).pinned).toBe(true);
    const roster = async () => (await (await fetch(f.url + "/api/bots",{headers})).json()).bots;
    const rename = await fetch(f.url + "/api/bots/" + bot.id + "/tasks/" + body.thread,{
      method:"PATCH",headers,body:JSON.stringify({title:"Plans"}),
    });
    expect(rename.status).toBe(200);
    expect((await roster())[0]).toMatchObject({id:bot.id,name:"Ken",tasks:[{title:"Plans",pinned:true}]});
  } finally {
    release.resolve();
    await first;
  }
});

it("recovers a legacy mobile attempt before the new marker table is installed", async () => {
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  try {
    await entered.promise;
    f.ledger.db.exec(`DROP TRIGGER preserve_edited_mobile_thread;
      DROP TRIGGER preserve_changed_new_mobile_thread; DROP TRIGGER preserve_pinned_new_mobile_thread;
      DROP TRIGGER preserve_new_mobile_thread_with_choice; DROP TRIGGER preserve_new_mobile_thread_with_updated_choice;
      DROP TRIGGER preserve_selected_new_mobile_thread; DROP TRIGGER preserve_reselected_new_mobile_thread;
      DROP TABLE mobile_new_thread_marks;`);
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    const reopened = new Ledger(f.file);
    try {
      expect(reopened.recoverPreparing("alice",body.id)).toBe(true);
      expect(reopened.db.prepare("SELECT id FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread)).toEqual({id:body.thread});
      expect(reopened.db.prepare("SELECT state FROM requests WHERE owner=? AND id=?").get("alice",body.id).state).toBe("retryable");
    } finally { reopened.db.close(); }
  } finally {
    release.resolve();
    await first;
  }
});

it("keeps an in-progress desktop handoff choice when recovering a first turn", async () => {
  f.settings.mobileDesktopHandoff = true;
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  try {
    await entered.promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"allow"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    f.behavior.desktopDraft = async () => ({state:"choose",devices:[
      {id:randomUUID(),name:"Work",code:"A1B2"}, {id:randomUUID(),name:"Home",code:"C3D4"},
    ]});
    const response = await fetch(f.url + "/api/bots/" + bot.id + "/messages",{
      method:"POST",headers,body:JSON.stringify({threadId:body.thread,sendId:randomUUID(),text:"Mở MISA trên máy tính"}),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({error:"Choose a computer for this request."});
    expect(f.ledger.db.prepare("SELECT 1 FROM mobile_native_choices WHERE owner=? AND thread=?").get("alice",body.thread)).toBeTruthy();
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
    expect(f.ledger.db.prepare("SELECT 1 FROM mobile_native_choices WHERE owner=? AND thread=?").get("alice",body.thread)).toBeTruthy();
  } finally {
    release.resolve();
    await first;
  }
});

for (const retryable of [false, true]) {
it(`keeps a direct handoff when the first turn ${retryable ? "is rejected" : "is recovered"}`, async () => {
  f.settings.mobileDesktopHandoff = true;
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  const offered = Promise.withResolvers(), accept = Promise.withResolvers();
  let handoff;
  try {
    await entered.promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"allow"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    f.behavior.desktopDraft = async () => { offered.resolve(); await accept.promise; return {state:"received"}; };
    const sendId = randomUUID();
    handoff = fetch(f.url + "/api/bots/" + bot.id + "/messages",{
      method:"POST",headers,body:JSON.stringify({threadId:body.thread,sendId,text:"Mở MISA trên máy tính"}),
    });
    await offered.promise;
    if (retryable) {
      f.behavior.chatRejection = 429;
      release.resolve();
      expect((await first).status).toBe(503);
      expect(f.ledger.db.prepare("SELECT state FROM requests WHERE owner=? AND id=?").get("alice",body.id).state).toBe("retryable");
    } else {
      f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
      expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
    }
    accept.resolve();
    expect((await handoff).status).toBe(200);
    expect(f.ledger.db.prepare("SELECT state FROM mobile_turns WHERE owner=? AND id=?").get("alice",sendId).state).toBe("desktop");
  } finally {
    accept.resolve();
    release.resolve();
    await Promise.all([first,handoff]);
  }
});
}

it("keeps a user-selected native task when recovering its first turn", async () => {
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  try {
    await entered.promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"deny"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    const selected = await fetch(f.url + "/api/bots/" + bot.id + "/tasks/" + body.thread,{
      method:"POST",headers,body:"{}",
    });
    expect(selected.status).toBe(200);
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
    expect(f.ledger.db.prepare("SELECT thread FROM mobile_native_selection WHERE owner=? AND bot=?").get("alice",bot.id)).toEqual({thread:body.thread});
  } finally {
    release.resolve();
    await first;
  }
});

for (const {recoverBeforeReply, editDuring} of [
  {recoverBeforeReply:false,editDuring:false}, {recoverBeforeReply:true,editDuring:false},
  {recoverBeforeReply:true,editDuring:true},
  {recoverBeforeReply:true,editDuring:"model"},
  {recoverBeforeReply:true,editDuring:"default"},
  {recoverBeforeReply:false,editDuring:"default"},
  {recoverBeforeReply:true,editDuring:"default-remove-sibling"},
  {recoverBeforeReply:true,editDuring:"default-keep-sibling"},
]) {
  it(`handles an offline handoff (recovery first: ${recoverBeforeReply}, edited: ${editDuring})`, async () => {
    f.settings.mobileDesktopHandoff = true;
    const body = message();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
    const first = f.call("/send",cookie,body);
    const offered = Promise.withResolvers(), answer = Promise.withResolvers();
    let handoff;
    try {
      await entered.promise;
      await f.call("/code",null,{email:"alice@example.test"});
      const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"allow"});
      const {token} = await login.json();
      const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
      const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
      f.behavior.desktopDraft = async () => { offered.resolve(); await answer.promise; return {state:"offline"}; };
      handoff = fetch(f.url + "/api/bots/" + bot.id + "/messages",{
        method:"POST",headers,body:JSON.stringify({threadId:body.thread,sendId:randomUUID(),text:"Mở MISA trên máy tính"}),
      });
      await offered.promise;
      if (editDuring === true) expect((await f.call("/rename",cookie,{account:"alice",thread:body.thread,title:"Keep me"})).status).toBe(200);
      const expire = () => f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
      if (recoverBeforeReply) {
        expire();
        expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
      }
      if (editDuring === "model") {
        const selected = {instanceId:"startupbot-text",model:f.config.model};
        const patch = await fetch(f.url + "/api/bots/" + bot.id + "/tasks/" + body.thread,{
          method:"PATCH",headers,body:JSON.stringify({modelSelection:selected,requireAvailableModel:true}),
        });
        expect(patch.status).toBe(200);
      }
      const botPath = f.url + "/api/bots/" + bot.id;
      const selection = {instanceId:"startupbot-text",model:"fixture/new"};
      const editsDefault = String(editDuring).startsWith("default");
      if (editsDefault) {
        f.config.mobileModels = [{model:selection.model,maxOutput:32,maxPromptUsdPerMillion:1,maxOutputUsdPerMillion:1}];
        f.save();
        let sibling;
        if (editDuring !== "default") {
          const created = await fetch(botPath + "/tasks",{method:"POST",headers,body:"{}"});
          sibling = (await created.json()).bot.threadId;
        }
        const patch = await fetch(botPath + "/model",{method:"PATCH",headers,body:JSON.stringify(selection)});
        expect(patch.status).toBe(200);
        if (editDuring === "default-remove-sibling")
          expect((await fetch(botPath + "/tasks/" + sibling,{method:"DELETE",headers})).status).toBe(200);
      }
      if (!recoverBeforeReply) expire();
      answer.resolve();
      expect((await handoff).status).toBe(409);
      if (!recoverBeforeReply) expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
      const remaining = f.ledger.db.prepare("SELECT title FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread);
      if (editsDefault) {
        expect(Boolean(remaining)).toBe(editDuring !== "default-keep-sibling");
        const {bots:[retained]} = await (await fetch(f.url + "/api/bots",{headers})).json();
        expect(retained.id).toBe(bot.id);
        expect(retained.modelSelection).toEqual(selection);
        expect(retained.tasks[0].modelSelection.model).toBe(f.config.model);
        const created = await fetch(botPath + "/tasks",{method:"POST",headers,body:"{}"});
        const {bot:updated} = await created.json();
        expect(updated.tasks.find(t => t.threadId === updated.threadId).modelSelection).toEqual(selection);
        expect(f.generations).toHaveLength(0);
        expect(f.ledger.db.prepare("SELECT state,cost FROM requests WHERE owner=? AND id=?").get("alice",body.id))
          .toEqual({state:"retryable",cost:0});
        for (const task of updated.tasks)
          expect((await f.call("/delete",cookie,{account:"alice",thread:task.threadId})).status).toBe(200);
        expect(f.ledger.db.prepare("SELECT 1 FROM mobile_bot_models WHERE owner=? AND bot=?").get("alice",bot.id)).toBeUndefined();
      } else if (editDuring === "model") {
        expect(f.ledger.db.prepare("SELECT model FROM mobile_thread_models WHERE owner=? AND thread=?").get("alice",body.thread))
          .toEqual({model:f.config.model});
      } else if (editDuring) expect(remaining).toEqual({title:"Keep me"});
      else expect(remaining).toBeUndefined();
    } finally {
      answer.resolve(); release.resolve();
      await Promise.all([first,handoff]);
    }
  });
}

it("protects an existing sole bot default on upgrade without touching another owner's cleanup", () => {
  const {db} = f.ledger;
  for (const owner of ["alice","bob"]) {
    db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner,thread,"Draft",Date.now());
    db.prepare("INSERT INTO mobile_native_task_groups VALUES (?,?,?)").run(owner,thread,thread);
    if (owner === "alice") db.prepare("INSERT INTO mobile_bot_models VALUES (?,?,?)").run(owner,thread,f.config.model);
    db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,state,created) VALUES (?,?,?,?,?,?)")
      .run(owner,thread,"first","Draft","running",Date.now());
    db.prepare("INSERT INTO mobile_new_thread_marks VALUES (?,?,?)").run(owner,"first",thread);
    db.prepare("INSERT INTO mobile_handoff_guards VALUES (?,?,?,?,1,?)").run(owner,thread,"guard","first",Date.now()+300000);
  }
  const reopened = new Ledger(f.file);
  try {
    pilotServer(reopened,f.settings,f.http);
    expect(db.prepare("SELECT owner FROM mobile_new_thread_marks").all()).toEqual([{owner:"bob"}]);
    expect(db.prepare("SELECT owner,valid FROM mobile_handoff_guards ORDER BY owner").all())
      .toEqual([{owner:"alice",valid:0},{owner:"bob",valid:1}]);
  } finally { reopened.db.close(); }
});

it("preserves an explicitly switched wallet after an offline handoff", async () => {
  f.settings.mobileDesktopHandoff = true;
  const body = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeKey = async () => { entered.resolve(); await release.promise; };
  const first = f.call("/send",cookie,body);
  const offered = Promise.withResolvers(), answer = Promise.withResolvers();
  let handoff;
  try {
    await entered.promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"allow"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    f.behavior.desktopDraft = async () => { offered.resolve(); await answer.promise; return {state:"offline"}; };
    handoff = fetch(f.url + "/api/bots/" + bot.id + "/messages",{
      method:"POST",headers,body:JSON.stringify({threadId:body.thread,sendId:randomUUID(),text:"Mở MISA trên máy tính"}),
    });
    await offered.promise;
    f.behavior.chatRejection = 429;
    release.resolve();
    expect((await first).status).toBe(503);
    expect((await f.call("/provider/use-wallet",cookie,{account:"alice",thread:body.thread})).status).toBe(200);
    answer.resolve();
    expect((await handoff).status).toBe(409);
    expect(f.ledger.db.prepare("SELECT 1 FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread)).toBeTruthy();
  } finally {
    answer.resolve(); release.resolve();
    await Promise.all([first,handoff]);
  }
});

it("keeps the thread when an uncertain expired handoff overlaps a later offline handoff", async () => {
  f.settings.mobileDesktopHandoff = true;
  const body = message();
  const keyEntered = Promise.withResolvers(), releaseKey = Promise.withResolvers();
  f.behavior.beforeKey = async () => { keyEntered.resolve(); await releaseKey.promise; };
  const first = f.call("/send",cookie,body);
  const started = [Promise.withResolvers(),Promise.withResolvers()];
  const release = [Promise.withResolvers(),Promise.withResolvers()];
  const handoffs = [];
  let reopened;
  try {
    await keyEntered.promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"allow"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    let index = 0;
    f.behavior.desktopDraft = async () => { const i=index++; started[i].resolve(); await release[i].promise; return {state:"offline"}; };
    for (let i=0; i<2; i++) {
      handoffs.push(fetch(f.url + "/api/bots/" + bot.id + "/messages",{
        method:"POST",headers,body:JSON.stringify({threadId:body.thread,sendId:randomUUID(),text:"Mở MISA trên máy tính"}),
      }));
      await started[i].promise;
    }
    const oldest = f.ledger.db.prepare("SELECT token FROM mobile_handoff_guards WHERE owner=? AND thread=? ORDER BY rowid LIMIT 1").get("alice",body.thread);
    const now = Date.now();
    f.ledger.db.prepare("UPDATE mobile_handoff_guards SET expires=? WHERE token=?").run(now + 1,oldest.token);
    reopened = new Ledger(f.file);
    let ticks = 0;
    const clock = vi.spyOn(Date,"now").mockImplementation(() => now + ticks++);
    try { pilotServer(reopened,f.settings,f.http); } finally { clock.mockRestore(); }
    expect(reopened.db.prepare("SELECT count(*) n FROM mobile_handoff_guards WHERE owner=? AND thread=?").get("alice",body.thread).n).toBe(2);
    expect(reopened.db.prepare("SELECT 1 FROM mobile_new_thread_marks WHERE owner=? AND thread=?").get("alice",body.thread)).toBeTruthy();
    reopened.db.prepare("UPDATE mobile_handoff_guards SET expires=0 WHERE token=?").run(oldest.token);
    pilotServer(reopened,f.settings,f.http);
    expect(reopened.db.prepare("SELECT valid FROM mobile_handoff_guards WHERE owner=? AND thread=?").get("alice",body.thread).valid).toBe(0);
    reopened.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    expect(reopened.recoverPreparing("alice",body.id)).toBe(true);
    release[1].resolve();
    expect((await handoffs[1]).status).toBe(409);
    expect(reopened.db.prepare("SELECT 1 FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread)).toBeTruthy();
  } finally {
    release.forEach(gate => gate.resolve()); releaseKey.resolve();
    await Promise.all([first,...handoffs]);
    reopened?.db.close();
  }
});

it("cleans an empty thread when a guarded retry and its handoff both fail", async () => {
  f.settings.mobileDesktopHandoff = true;
  const body = message();
  const entered = [Promise.withResolvers(),Promise.withResolvers()];
  const keys = [Promise.withResolvers(),Promise.withResolvers()];
  let keyIndex = 0;
  f.behavior.beforeKey = async () => { const i=keyIndex++; entered[i].resolve(); await keys[i].promise; };
  const first = f.call("/send",cookie,body);
  const offered = Promise.withResolvers(), answer = Promise.withResolvers();
  let handoff, retry;
  try {
    await entered[0].promise;
    await f.call("/code",null,{email:"alice@example.test"});
    const login = await f.call("/login",null,{email:"alice@example.test",otp:"12345678",client:"companion",desktopDrafts:"allow"});
    const {token} = await login.json();
    const headers = {authorization:"Bearer " + token,"content-type":"application/json"};
    const {bots:[bot]} = await (await fetch(f.url + "/api/bots",{headers})).json();
    f.behavior.desktopDraft = async () => { offered.resolve(); await answer.promise; return {state:"offline"}; };
    handoff = fetch(f.url + "/api/bots/" + bot.id + "/messages",{
      method:"POST",headers,body:JSON.stringify({threadId:body.thread,sendId:randomUUID(),text:"Mở MISA trên máy tính"}),
    });
    await offered.promise;
    f.ledger.db.prepare("UPDATE inference_attempts SET expires=0 WHERE owner=? AND id=?").run("alice",body.id);
    expect(f.ledger.recoverPreparing("alice",body.id)).toBe(true);
    f.ledger.db.prepare("UPDATE users SET keyState=NULL WHERE id='alice' AND keyState='provisioning'").run();
    retry = f.call("/send",cookie,body);
    await entered[1].promise;
    f.behavior.chatRejection = 429;
    keys[1].resolve();
    expect((await retry).status).toBe(503);
    answer.resolve();
    expect((await handoff).status).toBe(409);
    expect(f.ledger.db.prepare("SELECT 1 FROM mobile_threads WHERE owner=? AND id=?").get("alice",body.thread)).toBeUndefined();
  } finally {
    keys.forEach(gate => gate.resolve()); answer.resolve();
    await Promise.all([first,retry,handoff]);
  }
});

it("holds ambiguous charges across reopen and frees the concurrency slot on truncated streams", async () => {
  f.config.managedLimits.concurrent = 1;
  f.save();
  f.behavior.disconnect = true;
  const body = message();
  expect(await (await f.call("/send", cookie, body)).text()).toContain("interrupted");
  const reopened = new Ledger(f.file);
  try {
    expect(reopened.db.prepare("SELECT state,generation FROM requests WHERE id=?").get(body.id)).toMatchObject({ state:"held", generation:expect.stringMatching(/^gen-/) });
    expect(reopened.db.prepare("SELECT state FROM mobile_turns WHERE id=?").get(body.id).state).toBe("interrupted");
  } finally { reopened.db.close(); }
  f.behavior.disconnect = false;
  expect(await (await f.call("/send", cookie, message())).text()).toContain('"state":"complete"');
});

it("does not send another response if writer cleanup fails after a streamed answer", async () => {
  f.ledger.db.exec(`CREATE TEMP TRIGGER fail_release BEFORE DELETE ON mobile_history_writers
    BEGIN SELECT RAISE(ABORT, 'fixture cleanup failure'); END`);
  const warning = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await f.call("/send", cookie, message());
    expect(response.status).toBe(200);
    const frames = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
    expect(frames.filter(frame => frame.state)).toEqual([{state:"complete"}]);
    expect(warning).toHaveBeenCalledWith("AI pilot request failed after response started");
    expect(f.generations).toHaveLength(1);
  } finally {
    warning.mockRestore();
    f.ledger.db.exec("DROP TRIGGER fail_release");
  }
});

it("closes a partial stream when neither completion nor interruption can be saved", async () => {
  const gate = Promise.withResolvers();
  f.behavior.chatGate = gate.promise;
  f.ledger.db.exec(`CREATE TEMP TRIGGER fail_finish BEFORE UPDATE OF state ON mobile_turns
    WHEN NEW.state IN ('complete','interrupted') BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`);
  const warning = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await f.call("/send", cookie, message());
    expect(response.status).toBe(200);
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("Xin ");
    gate.resolve();
    let rest = "";
    await expect((async () => {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        rest += new TextDecoder().decode(chunk.value);
      }
    })()).rejects.toThrow();
    expect(rest).not.toContain('"state":"complete"');
    expect(warning).toHaveBeenCalledWith("AI pilot request failed after response started");
    expect(f.generations).toHaveLength(1);
  } finally {
    gate.resolve();
    warning.mockRestore();
    f.ledger.db.exec("DROP TRIGGER fail_finish");
  }
});

it("keeps simultaneous accounts within one global monetary ceiling and reloads the kill switch", async () => {
  f.grant("bob");
  const bob = await f.login("bob");
  f.config.managedLimits.dailyMicros = 11500;
  f.save();
  const gate = Promise.withResolvers();
  f.behavior.chatGate = gate.promise;
  const attempts = await Promise.all([f.call("/send", cookie, message()), f.call("/send", bob, message({ account:"bob" }))])
    .finally(() => gate.resolve());
  await Promise.all(attempts.map(r => r.text()));
  expect(attempts.map(r => r.status).sort()).toEqual([200,429]);
  f.config.managedLimits.enabled = false;
  f.save();
  expect((await f.call("/send", cookie, message())).status).toBe(503);
  expect(f.generations).toHaveLength(1);
});

it("enforces account rate limits, administrative suspension and capped responses", async () => {
  f.behavior.finish = "length";
  f.config.managedLimits.requestsPerMinute = 1;
  f.save();
  expect(await (await f.call("/send", cookie, message())).text()).toContain('"state":"limited"');
  expect((await f.call("/send", cookie, message())).status).toBe(429);
  f.ledger.db.prepare("INSERT INTO managed_suspensions VALUES (?)").run("alice");
  expect((await f.call("/send", cookie, message())).status).toBe(403);
  expect(f.generations).toHaveLength(1);
});


it("stops a live generation while preserving its unresolved charge, then admits another turn", async () => {
  f.behavior.delay = 2000;
  const ctl = new AbortController(), id = randomUUID();
  const response = await f.call("/send", cookie, message({ id }), { signal:ctl.signal });
  const reader = response.body.getReader();
  expect((await reader.read()).value.length).toBeGreaterThan(0);
  ctl.abort();
  await expect.poll(() => f.ledger.db.prepare("SELECT state FROM mobile_turns WHERE id=?").get(id).state).toBe("interrupted");
  expect(f.ledger.db.prepare("SELECT state FROM requests WHERE id=?").get(id).state).toBe("held");
  expect(f.ledger.db.prepare("SELECT count(*) n FROM active_requests").get().n).toBe(0);
  f.behavior.delay = 1;
  expect(await (await f.call("/send", cookie, message())).text()).toContain('"state":"complete"');
});

it("includes the visible answer when continuing an output-limited turn", async () => {
  f.behavior.finish = "length";
  expect(await (await f.call("/send", cookie, message())).text()).toContain('"state":"limited"');
  const { turns } = await (await f.call("/history", cookie, { account:"alice", thread })).json();
  expect(turns[0].answer).toBeTruthy();
  f.behavior.finish = "stop";
  expect(await (await f.call("/send", cookie, message({ prompt:"Continue" }))).text()).toContain('"state":"complete"');
  expect(f.generations.at(-1).messages.slice(-3)).toEqual([
    { role:"user", content:turns[0].prompt }, { role:"assistant", content:turns[0].answer }, { role:"user", content:"Continue" },
  ]);
});

it("offers only allowlisted text skills and keeps the context window bounded", async () => {
  expect((await f.call("/send", cookie, message({ skill:"unknown" }))).status).toBe(400);
  for (let n = 0; n < 4; n++)
    expect((await (await f.call("/send", cookie, message({ skill:"translate", prompt:String(n).repeat(6000) }))).text())).toContain("complete");
  const last = f.generations.at(-1);
  expect(last.messages[0].content).toContain("Translate only");
  expect(last.messages.length).toBe(4);
  expect(last.tools).toBeUndefined();
});

it("leaves a cancelled request unsent while the issuer is verifying its session", async () => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeMe = () => { started.resolve(); return release.promise; };
  const ctl = new AbortController();
  const result = f.call("/send", cookie, message(), { signal:ctl.signal }).catch(error => error.name);
  await started.promise;
  ctl.abort();
  expect(await result).toBe("AbortError");
  await new Promise(resolve => setTimeout(resolve, 30));
  release.resolve();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(f.generations).toHaveLength(0);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});

it.each([["/sessions","beforeListSessions"],["/devices","beforeInstallations"],["/sessions/revoke","beforeListSessions"]])("withholds %s after logout during issuer lookup",async(path,hook)=>{
  const second=await f.login("alice");
  const listed=await (await f.call("/sessions",cookie,{account:"alice"})).json();
  const sessionId=listed.sessions.find(item=>!item.current).id;
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.behavior[hook]=()=>{started.resolve();return release.promise;};
  const pending=f.call(path,cookie,{account:"alice",sessionId});
  await started.promise;
  try {
    expect((await f.call("/logout",cookie,{})).status).toBe(200);
  } finally {release.resolve();}
  const response=await pending;
  expect(response.status).toBe(401);
  expect((await response.json()).error.code).toBe("signed_out");
  expect((await f.call("/threads",second)).status).toBe(200);
});

it.each(["targets","status"])("rejects legacy desktop %s after logout while the broker is pending",async operation=>{
  f.settings.mobileDesktopHandoff=true;
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let offers=0;
  f.behavior.desktopDraft=async path=>{
    if (!path.endsWith("/"+operation)) {offers++;return {state:"waiting"};}
    entered.resolve();
    await release.promise;
    return operation==="status"?{state:"received"}:{state:"ready",id:randomUUID(),listener:randomUUID()};
  };
  const pending=operation==="targets"?f.call("/send",cookie,message({prompt:"Mở Excel"}))
    :f.call("/desktop-status",cookie,{account:"alice",id:randomUUID()});
  await entered.promise;
  try {expect((await f.call("/logout",cookie,{})).status).toBe(200);}
  finally {release.resolve();}
  const response=await pending;
  expect(response.status).toBe(401);
  expect((await response.json()).error.code).toBe("signed_out");
  expect(offers).toBe(0);
});

it("admits a verified new account once within an explicitly funded trial cohort", async () => {
  f.config.mobileTrial = { creditMicros:30000, maxAccounts:1, days:2 };
  f.save();
  const trial = await f.login("trial"), late = await f.login("late");
  expect(await (await f.call("/send", trial, message({ account:"trial" }))).text()).toContain("complete");
  expect((await f.call("/send", late, message({ account:"late" }))).status).toBe(402);
  expect(await (await f.call("/send", trial, message({ account:"trial" }))).text()).toContain("complete");
  expect(f.ledger.summary("trial").included).toBe(29800);
  expect(f.ledger.order("trial","monthly",f.config,randomUUID()).state).toBe("pending");
  expect(f.ledger.db.prepare("SELECT count(*) n FROM orders WHERE sku='mobile_trial'").get().n).toBe(1);
});

it.each([
  ["What currency does that country use? One English word only.", "Yen", ".", "Yen"],
  ["Thủ đô Nhật Bản? Một từ tiếng Anh.", "To", "kyo.", "Tokyo"],
  ["What is its ISO currency code? Three uppercase letters only.", "JPY.", "", "JPY"],
  ["What is it? One word.", "Yen.", " It is used in Japan.", "Yen. It is used in Japan."],
  ["Where? One word.", "Where", "?", "Where?"],
  ["What is it? One word.", "U.S", ".", "U.S."],
  ["What is it? One word.", "Dr", ".", "Dr."],
  ["What is it? One word.", "2.", "5", "2.5"],
  ["What is it? One word.", "Wait.", "..", "Wait..."],
  ["Repeat this verbatim? One word.", "Tokyo", ".", "Tokyo."],
  ["Đây là từ viết tắt nào? Một từ.", "Prof", ".", "Prof."],
  ["What is it?", "Yes", ".", "Yes."],
])("keeps the streamed and reloaded answer identical for %s (%s%s)", async (prompt, firstText, lastText, expected) => {
  Object.assign(f.behavior, {firstText,lastText});
  const body = message({prompt});
  const response = await f.call("/send",cookie,body);
  const frames = (await response.text()).trim().split("\n").map(row => JSON.parse(row));
  expect(frames.at(-1).state).toBe("complete");
  expect(frames.map(row => row.text ?? "").join("")).toBe(expected);
  const saved = await (await f.call("/history",cookie,{account:"alice",thread})).json();
  expect(saved.turns).toMatchObject([{id:body.id, prompt, answer:expected}]);
  expect(f.generations).toHaveLength(1);
});

it("preserves a dot on a truncated answer and outside the chat skill", async () => {
  Object.assign(f.behavior, {firstText:"Yen.",lastText:"",finish:"length"});
  const prompt = "What currency? One word.";
  for (const skill of ["chat","translate"]) {
    const response = await f.call("/send",cookie,message({prompt,skill}));
    const frames = (await response.text()).trim().split("\n").map(row => JSON.parse(row));
    expect(frames.map(row => row.text ?? "").join("")).toBe("Yen.");
    expect(frames.at(-1).state).toBe(skill === "chat" ? "limited" : "complete");
    f.behavior.finish = "stop";
  }
});

it("guides short answers in chat without changing user text or translation instructions", async () => {
  const prompt = "Copy this exactly: Dr.";
  for (const skill of ["chat", "translate"]) {
    const response = await f.call("/send", cookie, message({ skill, prompt, thread:randomUUID() }));
    expect(await response.text()).toContain("complete");
    const { messages } = f.generations.at(-1);
    expect(messages.at(-1)).toEqual({ role:"user", content:prompt });
    const system = messages[0].content;
    if (skill === "chat") {
      expect(system).toContain("without a closing period");
      expect(system).toContain("genuine questions");
      expect(system).toContain("exact formatting requests");
    } else {
      expect(system).toContain("Translate only");
      expect(system).not.toContain("without a closing period");
    }
  }
  expect(f.generations).toHaveLength(2);
});

it("uses only reviewed text instructions from the bundled campaign and outreach skills", async () => {
  for (const [skill, expected] of [["campaign-plan","Campaign Brief Structure"],["draft-outreach","Relevance line"]]) {
    const response = await f.call("/send", cookie, message({ skill }));
    expect(await response.text()).toContain("complete");
    const request = f.generations.at(-1);
    expect(request.messages[0].content).toContain(expected);
    expect(request.messages[0].content).not.toContain("Step 4 - Create the draft");
    expect(request.tools).toBeUndefined();
  }
});

it("lists the signed-in owner's registered computer labels without granting computer access", async () => {
  expect((await (await f.call("/devices",cookie,{account:"alice"})).json()).devices)
    .toEqual([{ name:"alice laptop", platform:"darwin", appVersion:"1.0.0" }]);
  expect((await f.call("/devices", cookie, {account:"bob"})).status).toBe(409);
  expect((await f.call("/devices", null, {account:"alice"})).status).toBe(401);
});

it("pages older turns once with deterministic ordering for identical timestamps", async () => {
  const db = f.ledger.db, stamp = Date.now(), ids = Array.from({length:15}, () => randomUUID()).sort();
  db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run("alice",thread,"History",stamp);
  for (const id of ids) db.prepare("INSERT INTO mobile_turns VALUES (?,?,?,?,?,?,?)").run("alice",thread,id,"q","a","complete",stamp);
  const scope = {account:"alice",thread};
  const first = await (await f.call("/history",cookie,scope)).json();
  const older = await (await f.call("/history",cookie,{...scope,before:first.next})).json();
  expect(first.turns).toHaveLength(12);
  expect(older.next).toBe(null);
  expect([...older.turns,...first.turns].map(r => r.id)).toEqual(ids);
});

it("lists redacted sessions and revokes one or all at the issuer without affecting another account", async () => {
  const second = await f.login("alice"), bob = await f.login("bob");
  const scope = { account:"alice" };
  const sessions = (await (await f.call("/sessions", cookie, scope)).json()).sessions;
  expect(sessions).toHaveLength(2);
  for (const view of sessions) expect(Object.keys(view).sort()).toEqual(["createdAt","current","expiresAt","id"]);
  expect(sessions.map(s => s.current)).toEqual([true,false]);
  const foreign = (await (await f.call("/sessions", bob, { account:"bob" })).json()).sessions[0];
  expect((await f.call("/sessions/revoke", cookie, { ...scope, sessionId:foreign.id })).status).toBe(404);
  expect((await f.call("/sessions/revoke", cookie, { ...scope, sessionId:sessions[1].id })).status).toBe(200);
  expect((await f.call("/threads", second)).status).toBe(401);
  const third = await f.login("alice");
  const walletToken = "sbpilot_session_" + randomUUID();
  f.ledger.db.prepare("INSERT INTO wallet_sessions VALUES (?,?,?)").run(digest(walletToken),"alice",Date.now()+60000);
  expect(f.ledger.authenticate(walletToken, true)).toBe("alice");
  f.behavior.authOffline = true;
  expect((await f.call("/sessions/logout-all", cookie, scope)).status).toBe(503);
  f.behavior.authOffline = false;
  expect((await f.call("/sessions/logout-all", cookie, { account:"bob" })).status).toBe(409);
  expect((await f.call("/sessions/logout-all", cookie, scope)).status).toBe(200);
  expect(() => f.ledger.authenticate(walletToken, true)).toThrow();
  for (const handle of [third,cookie]) expect((await f.call("/threads", handle)).status).toBe(401);
  expect((await f.call("/threads", bob)).status).toBe(200);
});

it("pauses skills, denies unbound runtime requests and reports account credit without acquiring a trial", async () => {
  const before = f.generations.length;
  f.config.disabledMobileSkills = ["translate"];
  f.save();
  for (const runtime of ["cloud","local","document","future"]) {
    expect((await f.call("/send", cookie, message({ runtime }))).status).toBe(409);
  }
  expect((await f.call("/send", cookie, message({ skill:"translate" }))).status).toBe(409);
  const usage = await (await f.call("/account-usage", cookie, { account:"alice" })).json();
  expect(usage.available).toBeGreaterThan(0);
  expect(usage.byokTodayUTC).toEqual({ settled:0, pending:0 });
  expect((await f.call("/account-usage", cookie, { account:"bob" })).status).toBe(409);
  expect(f.generations).toHaveLength(before);
  f.config.mobileTrial = { creditMicros:30000, days:2, maxAccounts:3 };
  f.save();
  const bob = await f.login("bob");
  expect((await (await f.call("/account-usage", bob, { account:"bob" })).json()).available).toBe(0);
  await (await f.call("/send", bob, message({ account:"bob" }))).text();
  expect(f.generations).toHaveLength(before+1);
  f.config.managedLimits.trialPaused = true;
  f.save();
  expect((await f.call("/send", bob, message({ account:"bob" }))).status).toBe(402);
  expect((await (await f.call("/account-usage", bob, { account:"bob" })).json()).available).toBe(0);
  const paid = await f.call("/send", cookie, message());
  expect(paid.status).toBe(200);
  await paid.text();
});

it("does not issue a wallet session from a verification that overlapped logout everywhere", async () => {
  const email = "alice@example.test";
  invite(f.ledger, "alice", email);
  await f.call("/code", null, { email });
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.beforeCurrent = async () => {
    f.behavior.beforeCurrent = undefined;
    started.resolve();
    await release.promise;
  };
  const verifying = fetch(f.url + "/wallet/verify-code", { method:"POST",
    headers:{ "content-type":"application/json" }, body:JSON.stringify({ email, otp:"12345678" }) });
  await started.promise;
  try {
    expect((await f.call("/sessions/logout-all", cookie, { account:"alice" })).status).toBe(200);
  } finally { release.resolve(); }
  expect((await verifying).status).toBe(401);
  expect(f.ledger.db.prepare("SELECT count(*) AS n FROM wallet_sessions WHERE owner='alice'").get().n).toBe(0);
});

it("revokes the selected wallet and retires local access even when the issuer response is lost", async () => {
  async function wallet(account) {
    const email = account + "@example.test";
    invite(f.ledger, account, email);
    await f.call("/code", null, { email });
    const result = await fetch(f.url + "/wallet/verify-code", { method:"POST",
      headers:{ "content-type":"application/json" }, body:JSON.stringify({ email, otp:"12345678" }) });
    expect(result.status).toBe(200);
    const { token } = await result.json();
    const { issuerSession } = f.ledger.db.prepare("SELECT issuerSession FROM wallet_issuer_sessions WHERE wallet=?").get(digest(token));
    return { token, issuerSession };
  }
  const first = await wallet("alice"), second = await wallet("alice"), other = await wallet("bob");
  expect((await f.call("/sessions/revoke", cookie, { account:"alice", sessionId:first.issuerSession })).status).toBe(200);
  expect(() => f.ledger.authenticate(first.token, true)).toThrow();
  expect(f.ledger.authenticate(second.token, true)).toBe("alice");
  f.behavior.loseRevocationResponse = true;
  expect((await f.call("/sessions/logout-all", cookie, { account:"alice" })).status).toBe(503);
  expect(() => f.ledger.authenticate(second.token, true)).toThrow();
  expect(f.ledger.authenticate(other.token, true)).toBe("bob");
  expect((await f.call("/threads", cookie)).status).toBe(401);
});

it("uses the same stylesheet as the existing mobile Inbox and its shared skin tokens", async () => {
  const page = await f.call("");
  expect(page.headers.get("content-security-policy")).toContain("style-src 'self'");
  expect(await page.text()).toContain('href="/mobile/inbox.css"');
  const sheet = await f.call("/inbox.css"), skin = await f.call("/skin.css");
  expect(await sheet.text()).toBe(readFileSync(new URL("../../cloudflare/control-plane/inbox/public/inbox.css", import.meta.url), "utf8"));
  expect(await skin.text()).toContain("--color-bubble-user:");
});

it("checks issuer revocation on wallet and inference, preserves sessions during outages and keeps engine credentials independent", async () => {
  const email = "alice@example.test", scope = { email, otp:"12345678" };
  invite(f.ledger, "alice", email);
  await f.call("/code", null, { email });
  const verified = await fetch(f.url + "/wallet/verify-code", { method:"POST",
    headers:{ "content-type":"application/json" }, body:JSON.stringify(scope) });
  expect(verified.status).toBe(200);
  const { token } = await verified.json();
  const issuerToken = [...f.tokens.keys()].at(-1);
  const stored = f.ledger.db.prepare("SELECT origin,sealed FROM wallet_issuer_credentials WHERE wallet=?").get(digest(token));
  expect(stored.origin).toBe(f.settings.accountOrigin);
  expect(Buffer.from(stored.sealed).includes(Buffer.from(issuerToken))).toBe(false);
  const call = (path, bearer, body) => fetch(f.url + path, { method:body ? "POST" : "GET",
    headers:{ authorization:"Bearer " + bearer, "content-type":"application/json" }, body:body && JSON.stringify(body) });
  const engine = f.ledger.issueEngineToken("alice");
  f.behavior.authOffline = true;
  expect((await call("/wallet", token)).status).toBe(503);
  expect((await call("/wallet/engine-token", token, {})).status).toBe(503);
  expect((await call("/v1/models", engine)).status).toBe(200);
  f.behavior.authOffline = false;
  expect((await call("/wallet", token)).status).toBe(200);
  f.tokens.delete(issuerToken); // The issuer revoked this credential without calling the mobile gateway.
  expect((await call("/v1/chat/completions", token, {})).status).toBe(401);
  expect((await call("/wallet", token)).status).toBe(401);
  expect((await call("/v1/models", engine)).status).toBe(200);
  expect(f.generations).toHaveLength(0);
  expect(f.ledger.db.prepare("SELECT count(*) AS n FROM wallet_issuer_credentials").get().n).toBe(0);

  const legacy = "sbpilot_session_" + randomUUID();
  f.ledger.db.prepare("INSERT INTO wallet_sessions VALUES (?,?,?)").run(digest(legacy),"alice",Date.now()+60000);
  expect((await call("/wallet", legacy)).status).toBe(401);
  expect(f.ledger.db.prepare("SELECT 1 FROM wallet_sessions WHERE token=?").get(digest(legacy))).toBeUndefined();
});

it("serves a browser-ready shared clipboard module and uses neutral reference-skin primary colors", async () => {
  const page = await (await fetch(f.url + "/mobile")).text();
  expect(page).toContain('href="/mobile/inbox.css"');
  const entry = await (await fetch(f.url + "/mobile/app.js")).text();
  expect(entry).toContain('import { copyText } from "./clipboard-write.js"');
  const icons = await fetch(f.url + "/mobile/commercial/compact-action.js");
  expect(icons.headers.get("content-type")).toContain("application/javascript");
  expect(await icons.text()).toContain("export function compactAction");
  const response = await fetch(f.url + "/mobile/clipboard-write.js");
  expect(response.headers.get("content-type")).toContain("application/javascript");
  const source = await response.text();
  const { copyText } = await import(/* @vite-ignore */ "data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  expect(await copyText(" ")).toBe("empty");
});

it("serves mobile copy from the registered catalogs with script, region and fallback handling", async () => {
  for (const [tag, locale, signIn] of [
    ["fr-CA", "fr", "Envoyer le code par e-mail"], ["ja-JP", "ja", "メールで確認コードを送信"],
    ["zh_Hant_HK", "zh-tw", "傳送電子郵件驗證碼"], ["zh-CN", "zh", "发送邮箱验证码"],
    ["pt-PT", "pt-br", "Enviar código por e-mail"], ["vi-VN", "vi", "Gửi mã qua email"],
    ["ar-EG", "en", "Send code by email"],
  ]) {
    const response = await f.call("/messages?lang=" + encodeURIComponent(tag));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.locale).toBe(locale);
    expect(data.messages.code).toBe(signIn);
    expect(data.messages.consent).toContain("OpenRouter");
    expect(data.messages.send).toBeTruthy();
    expect(data.messages["personalInbox.title"]).toBeUndefined();
  }
});

it("delivers localized catalog data inside the first HTML response", async () => {
  for (const [path, header, expected] of [
    ["/mobile", "xx;q=1,fr;q=0.25,zh-Hant-HK;q=0.9", "zh-tw"],
    ["/mobile?lang=ja-JP", "vi-VN", "ja"], ["/mobile", "vi;q=0,pt-PT", "pt-br"],
  ]) {
    const response = await fetch(f.url + path, { headers:{ "accept-language":header } });
    expect(response.status).toBe(200);
    expect(response.headers.get("vary")).toBe("Accept-Language");
    const shell = await response.text();
    expect(shell).toContain('<html lang="' + expected + '">');
    const json = shell.match(/<script id="mobileCatalog" type="application\/json">([^<]+)<\/script>/);
    expect(JSON.parse(json[1])).toMatchObject({ locale:expected, messages:{ code:expect.any(String) } });
  }
});

it("serves the shared Inbox Select module, rendered template and skin stylesheet", async () => {
  const page = await (await fetch(f.url + "/mobile")).text();
  expect(page).toContain('href="/mobile/inbox-select.css"');
  const assets = [
    ["catalog-i18n.js", "application/javascript", "export function localizeCodeField"],
    ["inbox-select.js", "application/javascript", 'from "./inbox-select-template.js"'],
    ["inbox-select-template.js", "application/javascript", 'export const selectMarkup'],
    ["inbox-select.css", "text/css", "[data-inbox-select] > svg"],
  ];
  for (const [path, mime, content] of assets) {
    const response = await fetch(f.url + "/mobile/" + path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(mime);
    expect(await response.text()).toContain(content);
  }
});

it("enforces the effective desktop skill pause before routing or charging",async()=>{
  f.settings.mobileDesktopHandoff=true;
  f.config.disabledMobileSkills=["desktop"];
  f.save();
  for (const input of [{prompt:"Mở Excel",skill:"chat"},{prompt:"Inspect the installed application",skill:"desktop",runtime:"desktop"}]) {
    const response=await f.call("/send",cookie,message(input));
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("skill_paused");
  }
  expect(f.generations).toHaveLength(0);
});

it("erases only the confirmed owner's chat, fences stale writes and preserves newer chats on retry", async () => {
  const bob = await f.login("bob");
  f.grant("bob");
  const send = (auth,extra) => f.call("/send",auth,message(extra));
  await (await send(cookie,{})).text();
  await (await send(bob,{account:"bob"})).text();
  const ledgerRows = () => f.ledger.db.prepare("SELECT * FROM requests ORDER BY owner,id").all();
  const billing = ledgerRows();
  expect(billing.length).toBe(2);
  const erase = {account:"alice",historyGeneration:0,confirm:"erase-standalone-history"};
  expect((await f.call("/history/erase",bob,erase)).status).toBe(409);
  expect((await f.call("/history/erase",cookie,{...erase,confirm:false})).status).toBe(400);
  let acknowledge;
  const started = new Promise(resolve => { f.behavior.onProviderStream = stream => { acknowledge = stream.finish; resolve(); }; });
  f.behavior.delay = 5000;
  const pending = send(cookie,{});
  await started;
  expect((await f.call("/history/erase",cookie,erase)).status).toBe(409);
  acknowledge();
  await (await pending).text();
  f.behavior.delay = 5;
  const settled = ledgerRows();
  expect((await f.call("/history/erase",cookie,erase)).status).toBe(200);
  expect(ledgerRows()).toEqual(settled);
  expect((await (await f.call("/threads",cookie)).json()).threads).toEqual([]);
  expect((await (await f.call("/threads",bob)).json()).threads).toHaveLength(1);
  expect((await send(cookie,{})).status).toBe(409);
  const fresh = randomUUID();
  await (await send(cookie,{thread:fresh,historyGeneration:1})).text();
  expect((await f.call("/history/erase",cookie,erase)).status).toBe(200);
  expect((await (await f.call("/threads",cookie)).json()).threads.map(t=>t.id)).toEqual([fresh]);
});

it("recovers an expired pre-dispatch hold before erasing its history", async () => {
  const original = f.ledger.summary("alice").purchased;
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  f.behavior.beforeKey = async () => { paused.resolve(); await resume.promise; };
  const body = message(), sending = f.call("/send",cookie,body);
  try {
    await paused.promise;
    f.ledger.db.exec("UPDATE inference_attempts SET expires=0; UPDATE mobile_history_writers SET expires=0");
    expect((await f.call("/history/erase",cookie,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
    expect(f.ledger.summary("alice").purchased).toBe(original);
    expect(f.ledger.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(body.id)).toEqual({state:"retryable",cost:0});
    resume.resolve();
    expect((await sending).status).toBe(409);
    expect(f.generations).toHaveLength(0);
    expect(f.ledger.db.prepare("SELECT * FROM mobile_turns").all()).toEqual([]);
  } finally {
    resume.resolve();
    await sending;
  }
});

it("honors an explicit mobile model and reconstructs historical model identity after a default change", async () => {
  const firstModel = f.config.model;
  const next = {model:"fixture/new",maxOutput:32,maxPromptUsdPerMillion:1,maxOutputUsdPerMillion:1};
  f.config.mobileModels = [next];
  f.save();
  const send = message({model:firstModel});
  expect(await (await f.call("/send",cookie,send)).text()).toContain('"state":"complete"');
  f.ledger.db.exec("DELETE FROM mobile_thread_models; DELETE FROM mobile_turn_models");
  f.config.mobileModels = [{model:firstModel,maxOutput:17,maxPromptUsdPerMillion:0.8,maxOutputUsdPerMillion:1.5}];
  Object.assign(f.config,next);
  f.save();
  expect(await (await f.call("/send",cookie,message())).text()).toContain('"state":"complete"');
  expect(f.generations.at(-1)).toMatchObject({model:firstModel,max_tokens:17});
  expect(await (await f.call("/send",cookie,message({model:next.model}))).text()).toContain('"state":"complete"');
  expect(f.generations.at(-1)).toMatchObject({model:next.model,max_tokens:32});
  expect((await f.call("/send",cookie,message({model:"unlisted/model"}))).status).toBe(409);
  f.config.mobileModels = [{model:firstModel,maxOutput:10}];
  f.save();
  expect((await f.call("/send",cookie,message())).status).toBe(503);
  expect(f.generations).toHaveLength(3);
});

it("rejects a selected model whose own cost bound exceeds the shared budget", async () => {
  const costly = {model:"fixture/costly",maxOutput:32768,maxPromptUsdPerMillion:100,maxOutputUsdPerMillion:100};
  f.config.mobileModels = [costly];
  f.save();
  const response = await f.call("/send",cookie,message({model:costly.model}));
  expect(response.status).toBe(429);
  expect((await response.json()).error.code).toBe("managed_budget_exhausted");
  expect(f.generations).toHaveLength(0);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});
it.each([true,false])("stops browser delivery on logout and settles admitted work (headers sent %s)", async sent => {
  const started = Promise.withResolvers(), body = message();
  f.behavior.deferFirstDelta = !sent;
  f.behavior.delay = 60000;
  f.behavior.onProviderStream = started.resolve;
  const pending = f.call("/send", cookie, body);
  const stream = await started.promise;
  const reader = sent ? (await pending).body.getReader() : null;
  if (reader) expect(new TextDecoder().decode((await reader.read()).value)).toContain("Xin ");
  expect((await f.call("/logout",cookie,{})).status).toBe(200);
  try {
    stream.delta("private");
    if (reader) expect((await reader.read()).done).toBe(true);
    else {
      const response = await pending;
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("");
    }
  } finally {
    stream.finish();
  }
  await vi.waitFor(() => {
    expect(f.generations).toHaveLength(1);
    expect(f.ledger.db.prepare("SELECT sum(spent) AS spent FROM grants WHERE owner=?").get("alice").spent).toBe(100);
    expect(f.ledger.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(body.id)).toMatchObject({state:"settled",cost:100});
    expect(f.ledger.db.prepare("SELECT state FROM mobile_turns WHERE id=?").get(body.id).state).toBe("complete");
  });
});

it("withholds a truncated provider error after logout and keeps the uncertain charge held", async () => {
  const started = Promise.withResolvers(), body = message();
  Object.assign(f.behavior,{deferFirstDelta:true,disconnect:true,delay:60000,onProviderStream:started.resolve});
  const pending = f.call("/send",cookie,body);
  const stream = await started.promise;
  try {
    expect((await f.call("/logout",cookie,{})).status).toBe(200);
  } finally { stream.finish(); }
  const response = await pending;
  expect(response.status).toBe(401);
  expect(await response.text()).toBe("");
  expect(f.generations).toHaveLength(1);
  expect(f.ledger.db.prepare("SELECT state FROM requests WHERE id=?").get(body.id).state).toBe("held");
  expect(f.ledger.db.prepare("SELECT state FROM mobile_turns WHERE id=?").get(body.id).state).toBe("interrupted");
});

it("withholds a preparation failure after logout and releases the unsent charge", async () => {
  const paused = Promise.withResolvers(), resume = Promise.withResolvers(), body = message();
  f.behavior.beforeKey = async () => { paused.resolve(); await resume.promise; throw Error("fixture unavailable"); };
  const pending = f.call("/send",cookie,body);
  await paused.promise;
  try {
    expect((await f.call("/logout",cookie,{})).status).toBe(200);
  } finally { resume.resolve(); }
  const response = await pending;
  expect(response.status).toBe(401);
  expect(await response.text()).toBe("");
  expect(f.generations).toHaveLength(0);
  expect(f.ledger.db.prepare("SELECT state,cost FROM requests WHERE id=?").get(body.id)).toEqual({state:"retryable",cost:0});
  expect(f.ledger.db.prepare("SELECT id FROM mobile_turns WHERE id=?").get(body.id)).toBeUndefined();
});
