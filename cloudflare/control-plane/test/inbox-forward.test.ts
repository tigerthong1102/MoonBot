import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "../src/personal-inbox-worker";
import { call, login, origin, testEnv, uuid } from "./fixtures/inbox-account";

type Account = Awaited<ReturnType<typeof login>>;
async function send(account: Account, room: string, data: object) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + "/api/rooms/" + room + "/shares", {
    method: "POST", headers: { cookie: account.cookie, origin, "content-type": "application/json", "x-inbox-sender": account.id },
    body: JSON.stringify({ nonce: uuid(), afterSeq: 0, ...data }),
  }), testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}
async function group(owner: Account, peer: Account) {
  const id = uuid();
  await call("rooms", owner.cookie, { id, kind: "group", title: "Discussion" });
  await call("rooms/" + id + "/invite", owner.cookie, { email: peer.email });
  await call("rooms/" + id + "/accept", peer.cookie, {});
  return id;
}
async function read(account: Account, id: string) {
  return (await call("rooms/" + id, account.cookie)).json<{posts:{kind:string; body:string; seq:number; fileSize?:number}[]}>();
}

it("shares a saved skill by ID across accounts and forwards tasks without granting library access", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test"), c = await login("c@example.test");
  const room = await group(a,b), dest = await group(b,c);
  const skill = { kind:"skill", body:"---\nname: sprint-plan\n---\n# Plan\nRead the current sprint." + " xyz".repeat(120) };
  expect((await send(a, room, skill)).ok).toBe(true);
  await call("rooms/" + room + "/posts", a.cookie, {nonce:uuid(), kind:"task", body:"Check the plan"});
  const {posts:[original, task]} = await read(b, room);
  expect((await call("saved", b.cookie, {action:"save", seq:original!.seq})).ok).toBe(true);
  const summary = await (await call("saved?summary=1", b.cookie)).json<{saved:{body:string}[]}>();
  expect(summary.saved[0]!.body).toBe(skill.body.slice(0,240)+"…");
  const preview = "saved?kind=skill&seq=" + original!.seq;
  expect(await (await call(preview, c.cookie)).json()).toMatchObject({saved:[]});
  expect(await (await call(preview, b.cookie)).json()).toMatchObject({saved:[skill]});
  const saved = {source:{saved:original!.seq}, nonce:uuid()};
  expect((await send(c, dest, saved)).status).toBe(404);
  expect((await send(b, dest, saved)).status).toBe(200);
  expect((await send(b, dest, saved)).status).toBe(200);
  expect((await send(b, dest, {source:{room,seq:task!.seq}})).ok).toBe(true);
  const {posts} = await read(c, dest);
  expect(posts).toMatchObject([skill, {kind:"task",body:"Check the plan"}]);
  expect(await (await call("rooms/"+dest+"/files/"+posts[0]!.seq+"?skill=1", c.cookie)).text()).toBe(skill.body);
  expect((await call("saved", b.cookie, {action:"delete",seq:original!.seq})).ok).toBe(true);
  expect((await send(b,dest,{source:saved.source})).status).toBe(404);
});

it("links file posts directly, checks both memberships and keeps one set of bytes across multiple hops", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test"), c = await login("c@example.test");
  const room = await group(a,b), dest = await group(b,c), last = await group(c,a);
  const body = "---\nname: sprint-plan\n---\n# Plan\n" + "x".repeat(9500);
  expect((await send(a, room, {kind:"skill",body})).ok).toBe(true);
  const {posts:[original]} = await read(b,room);
  const source = {room,seq:original!.seq};
  expect((await send(c,dest,{source})).status).toBe(404);
  expect((await send(a,dest,{source})).status).toBe(404);
  expect((await send(b,dest,{source,afterSeq:51})).ok).toBe(false);
  expect((await send(b,dest,{source})).status).toBe(200);
  const {posts:[copy]} = await read(c,dest);
  expect(copy).toMatchObject({kind:"file",fileSize:body.length});
  const path = "rooms/"+dest+"/files/"+copy!.seq;
  expect(new TextDecoder().decode(await (await call(path,c.cookie)).arrayBuffer())).toBe(body);
  expect((await call(path,a.cookie)).status).toBe(404);
  expect((await send(c,last,{source:{room:dest,seq:copy!.seq}})).ok).toBe(true);
  const {posts:[third]} = await read(a,last);
  const db = env.INBOX_DB;
  expect(await db.prepare("SELECT count(*) FROM inbox_uploads").first("count(*)")).toBe(1);
  expect(await db.prepare("SELECT count(*) FROM inbox_upload_parts").first("count(*)")).toBe(1);
  expect(await db.prepare("SELECT file_source FROM inbox_posts WHERE seq=?").bind(third!.seq).first("file_source")).toBe(original!.seq);
  await db.prepare("UPDATE inbox_uploads SET quarantined=1 WHERE post=?").bind(source.seq).run();
  expect((await call(path,c.cookie)).status).toBe(415);
  expect((await send(b,dest,{source})).ok).toBe(false);
  await db.prepare("UPDATE inbox_uploads SET quarantined=0 WHERE post=?").bind(source.seq).run();
  await call("rooms/"+dest+"/leave",c.cookie,{});
  expect((await call(path,c.cookie)).status).toBe(404);
  expect((await send(c,last,{source:{room:dest,seq:copy!.seq}})).ok).toBe(false);
  await db.prepare("DELETE FROM inbox_posts WHERE seq=?").bind(copy!.seq).run();
  expect(new TextDecoder().decode(await (await call("rooms/"+last+"/files/"+third!.seq,a.cookie)).arrayBuffer())).toBe(body);
  await db.prepare("DELETE FROM inbox_posts WHERE seq=?").bind(source.seq).run();
  expect((await read(a,last)).posts).toEqual([]);
});

it("retains inline sticker, voice, and static plugin behavior after forwarding", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test"), c = await login("c@example.test");
  const room = await group(a,b), dest = await group(b,c);
  const files = [
    { name:"startupbot-voice.webm", bytes:new Uint8Array([0x1a,0x45,0xdf,0xa3,1]), query:"play=1", type:"audio/webm" },
    { name:"sticker-"+uuid()+".png", bytes:Uint8Array.from(atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="),
      char => char.charCodeAt(0)), query:"sticker=1", type:"image/png" },
  ];
  for (const file of files) {
    const ctx = createExecutionContext();
    const result = await worker.fetch(new Request(origin+"/api/rooms/"+room+"/files/"+uuid(), {
      method:"POST", headers:{origin,cookie:a.cookie,"x-inbox-name":file.name,"x-inbox-sender":a.id}, body:file.bytes,
    }),testEnv,ctx);
    await waitOnExecutionContext(ctx);
    expect(result.status).toBe(201);
    const {seq} = (await read(b,room)).posts.at(-1)!;
    expect((await send(b,dest,{source:{room,seq}})).ok).toBe(true);
    const item = (await read(c,dest)).posts.at(-1)!;
    const res = await call("rooms/"+dest+"/files/"+item.seq+"?"+file.query,c.cookie);
    expect(res.headers.get("content-type")).toBe(file.type);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(file.bytes);
  }
  const manifest = {
    manifestVersion:2, pluginApi:1, execution:"sandboxed-ui", id:"sprint-board", name:"Sprint board",
    version:"1.0.0", capabilities:[], contributes:{panels:[
      {id:"plan",title:"Plan",ui:"static",rows:[{label:"Goal",value:"Ship"}]},
    ]},
  };
  expect((await send(a,room,{kind:"plugin",body:JSON.stringify(manifest)})).ok).toBe(true);
  const {seq} = (await read(b,room)).posts.at(-1)!;
  expect((await send(b,dest,{source:{room,seq}})).ok).toBe(true);
  const plugin = (await read(c,dest)).posts.at(-1)!;
  expect(plugin.body).toMatch(/\.plugin\.json$/);
  const downloaded = await call("rooms/"+dest+"/files/"+plugin.seq,c.cookie);
  expect(JSON.parse(new TextDecoder().decode(await downloaded.arrayBuffer()))).toEqual(manifest);
});

it("publishes only optional chat names and leaves routing and author identities intact", async () => {
  const a = await login("a@example.test",undefined,"river"), b = await login("b@example.test",undefined,"sun");
  const room = await group(a,b);
  const update = (displayName:string,twinName:string) => call("account/twin-username",a.cookie,{
    actor:a.id,previous:"river",username:"river",names:{displayName,twinName},
  });
  expect((await update("@someone","")).ok).toBe(false);
  expect((await update("River Lee","Moss")).ok).toBe(true);
  const profile = await (await call("me",a.cookie)).json();
  expect(profile).toMatchObject({displayName:"River Lee",twinName:"Moss",username:"river"});
  await call("rooms/"+room+"/posts",a.cookie,{nonce:uuid(),body:"Hello",kind:"text"});
  const message = (await read(b,room)).posts[0];
  expect(message).toMatchObject({displayName:"River Lee",authorUsername:"river"});
  expect(message).not.toHaveProperty("twinName");
  const direct = uuid();
  await call("rooms",a.cookie,{id:direct,kind:"direct",email:b.email});
  await call("rooms/"+direct+"/accept",b.cookie,{});
  const list = async () => (await call("rooms",b.cookie)).json<{rooms:{id:string;chatName:string}[]}>();
  expect((await list()).rooms.find(r=>r.id===direct)?.chatName).toBe("River Lee");
  expect((await update("","")).ok).toBe(true);
  expect((await list()).rooms.find(r=>r.id===direct)?.chatName).toBe("@river");
  expect((await read(b,room)).posts[0]).not.toHaveProperty("displayName");
});

it("keeps the bot identity on a forward and requires the bot in both groups", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test"), c = await login("c@example.test");
  const room = await group(a,b), dest = await group(b,c), bot = uuid();
  const db = env.INBOX_DB;
  const handle = "bot_k" + "a".repeat(64);
  await db.prepare("INSERT INTO inbox_bots(id,owner,name,username) VALUES(?,?,'Scout',?)").bind(bot,b.id,handle).run();
  const join = (id:string) => db.prepare("INSERT INTO inbox_room_bots(room,bot,owner) VALUES(?,?,?)").bind(id,bot,b.id).run();
  await call("rooms/"+room+"/posts",a.cookie,{nonce:uuid(),body:"Hello",kind:"text"});
  const source = {room,seq:(await read(b,room)).posts[0].seq};
  await join(dest);
  expect((await send(b,dest,{bot,source})).ok).toBe(false);
  await join(room);
  expect((await send(b,dest,{bot,source})).ok).toBe(true);
  const message = (await read(c,dest)).posts[0];
  expect(message).toMatchObject({botId:bot,botName:"Scout",body:"Hello"});
  expect(message).not.toHaveProperty("displayName");
  await db.prepare("UPDATE inbox_bots SET name='' WHERE id=?").bind(bot).run();
  await db.prepare("UPDATE inbox_posts SET bot_name='' WHERE seq=?").bind(message.seq).run();
  expect((await read(c,dest)).posts[0]).toMatchObject({botName:"@"+handle});
  await db.prepare("DELETE FROM inbox_room_bots WHERE bot=? AND room=?").bind(bot,dest).run();
  expect((await send(b,dest,{bot,source})).ok).toBe(false);
});
