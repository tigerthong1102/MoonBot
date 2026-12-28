import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { nativeHistory } from "../../apps/ai-pilot/native-history.mjs";
import { nativeUnread } from "../../apps/ai-pilot/native-unread.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

it("counts only new replies and acknowledges exactly the open account, thread and displayed batch", async () => {
  const f = await startMobileFixture();
  try {
    const signIn = async name => {
      const email = name+"@example.test";
      await f.call("/code",null,{email});
      const result = await f.call("/login",null,{client:"companion",desktopDrafts:"deny",email,otp:"12345678"});
      return (await result.json()).token;
    };
    const request = (token,path,body) => fetch(f.url+path,{method:body?"POST":"GET",
      headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:body && JSON.stringify(body)});
    const alice = await signIn("alice"), bob=await signIn("bob");
    const first = async token => (await (await request(token,"/api/bots?messages=1")).json()).bots[0];
    const bot = await first(alice);
    const threadId=bot.threadId, path="/api/bots/"+bot.id+"/read";
    const status = async token => (await first(token)).tasks.find(t=>t.threadId===threadId);
    const reply = (created = Date.now()) => {
      const id=randomUUID();
      f.ledger.db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,state,created) VALUES (?,?,?,?,?,?)")
        .run("alice",threadId,id,"hello","running",created);
      f.ledger.db.prepare("UPDATE mobile_turns SET state='complete',answer='hello back' WHERE owner=? AND id=?").run("alice",id);
      return id+"-answer";
    };
    expect((await status(alice)).unread).toBe(false);
    const changeSnooze = async snoozedUntil => {
      const response = await fetch(f.url+"/api/bots/"+bot.id+"/tasks/"+threadId, {
        method:"PATCH", headers:{authorization:"Bearer "+alice,"content-type":"application/json"},
        body:JSON.stringify({pinned:true,snoozedUntil}),
      });
      expect(response.status).toBe(200);
    };
    await changeSnooze(0);
    expect(await status(alice)).toMatchObject({snoozedUntil:0,pinned:true});
    const started = Date.now() - 60_000, beforeReply = Date.now();
    const delayed = reply(started), afterReply = Date.now();
    const latest = (await first(alice)).messages.at(-1);
    expect(latest).toMatchObject({id:delayed,role:"bot"});
    expect(latest.at).toBeGreaterThanOrEqual(beforeReply);
    expect(latest.at).toBeLessThanOrEqual(afterReply);
    const awakened = await status(alice);
    expect(awakened).toMatchObject({pinned:true,unreadThroughId:delayed,unreadThroughAt:latest.at});
    expect(awakened.snoozedUntil).toBeUndefined();
    expect((await request(alice,path,{threadId,throughId:delayed})).status).toBe(200);
    await f.reopen();
    const base="/api/threads/"+threadId;
    for (const suffix of ["/messages", "/export?format=json"]) {
      const {messages} = await (await request(alice,base+suffix)).json();
      expect(messages.map(m=>[m.role,m.at])).toEqual([["user",started],["bot",latest.at]]);
    }
    const hits = async token => (await (await request(token,"/api/search?q=hello")).json()).hits;
    expect((await hits(alice)).map(h=>[h.role,h.at])).toEqual([["bot",latest.at],["user",started]]);
    expect(await hits(bob)).toEqual([]);
    expect((await status(alice)).unread).toBe(false);
    const five=Array.from({length:5},reply);
    const throughId=five.at(-1);
    expect(await status(alice)).toMatchObject({unread:true,unreadCount:5,unreadThroughId:throughId});
    const until = Date.now()+60000;
    await changeSnooze(until);
    const sixth=reply();
    expect(await status(alice)).toMatchObject({snoozedUntil:until,pinned:true,unreadThroughId:sixth});
    expect((await request(bob,path,{threadId,throughId})).status).toBe(404);
    expect((await request(alice,path,{threadId:randomUUID(),throughId})).status).toBe(404);
    expect((await status(alice)).unreadCount).toBe(6);
    const otherPhone=await signIn("alice");
    for(let i=0;i<2;i++) {
      expect((await request(alice,path,{threadId,throughId})).status).toBe(200);
      expect(await status(otherPhone)).toMatchObject({unreadCount:1,unreadThroughId:sixth});
    }
    expect((await request(otherPhone,path,{threadId,throughId:sixth})).status).toBe(200);
    expect(await status(alice)).toMatchObject({unread:false});
    expect((await status(alice)).unreadCount).toBeUndefined();
    expect((await status(alice)).unreadThroughAt).toBeUndefined();
    reply();
    f.ledger.db.prepare("DELETE FROM mobile_turns WHERE owner=? AND thread=?").run("alice",threadId);
    expect((await status(alice)).unread).toBe(false);
    expect(f.ledger.db.prepare("SELECT count(*) AS n FROM mobile_reply_times WHERE owner='alice'").get().n).toBe(0);
  } finally { await f.close(); }
},30000);

it("keeps old turns untouched, times new inserts per owner and still reads by arrival sequence", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE mobile_turns(owner,thread,id,prompt,answer,state,created,PRIMARY KEY(owner,id));
      CREATE TABLE mobile_account_group_threads(owner,thread);
      CREATE TABLE mobile_native_choices(session,owner,thread,expires);
      CREATE TABLE mobile_byok_usage(owner,id,provider,model);
      CREATE TABLE mobile_handoff_attempts(owner,source,received);
      INSERT INTO mobile_turns VALUES('alice','chat','shared','older','old answer','complete',12);
    `);
    const page = owner => nativeHistory(db).threadPage(owner,"chat",{hash:""},20).messages;
    expect(page("alice").map(m=>m.at)).toEqual([12,12]);
    const notices = nativeUnread(db);
    expect(db.prepare("SELECT count(*) AS n FROM mobile_reply_times").get().n).toBe(0);
    expect(notices.status("alice","chat")).toEqual({unread:false});
    const before = Date.now();
    db.exec(`
      INSERT INTO mobile_turns VALUES('bob','chat','shared','question','new answer','limited',20);
      INSERT INTO mobile_turns VALUES('bob','chat','earlier','question','new answer','computer_needed',15);
      INSERT INTO mobile_turns VALUES('alice','chat','stopped','cancelled','','stopped',25);
      INSERT INTO mobile_account_group_threads VALUES('alice','group');
      INSERT INTO mobile_turns VALUES('alice','group','group-turn','question','group answer','complete',26);
    `);
    const bob = page("bob");
    expect(bob.map(m=>m.id)).toEqual(["earlier","earlier-answer","shared","shared-answer"]);
    expect(bob[1].at).toBeGreaterThanOrEqual(before);
    expect(bob[3].at).toBeGreaterThanOrEqual(before);
    expect(page("alice").map(m=>m.at)).toEqual([12,12,25]);
    expect(notices.status("alice","group")).toEqual({unread:false});
    expect(db.prepare("SELECT count(*) AS n FROM mobile_reply_times").get().n).toBe(3);
    db.exec("UPDATE mobile_reply_times SET replied_at=11 WHERE owner='bob' AND turn='shared'");
    expect(notices.status("bob","chat")).toEqual({unread:true,unreadCount:2,
      unreadThroughId:"earlier-answer",unreadThroughAt:bob[1].at});
    expect(notices.read("bob","chat","shared-answer")).toBe(true);
    expect(notices.status("bob","chat")).toMatchObject({unreadCount:1,unreadThroughId:"earlier-answer"});
    db.exec("UPDATE mobile_turns SET answer='updated notice' WHERE owner='bob' AND id='earlier'");
    expect(page("bob")[1].at).toBe(bob[1].at);
    db.exec("DELETE FROM mobile_reply_times WHERE owner='bob' AND turn='earlier'");
    expect(notices.status("bob","chat")).toEqual({unread:true,unreadCount:1,unreadThroughId:"earlier-answer"});
  } finally { db.close(); }
});
