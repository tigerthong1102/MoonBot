import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { call, login, uuid } from "./fixtures/inbox-account";

it("suggests active shared people, named Twins and group bots without exposing private accounts", async () => {
  const a = await login("a@example.test",undefined,"river");
  const b = await login("b@example.test",undefined,"brook");
  const c = await login("c@example.test",undefined,"outside");
  const room = uuid(), bot = uuid();
  const contacts = async (cookie:string) => {
    const res = await call("rooms/contacts",cookie);
    expect(res.status).toBe(200);
    return (await res.json<{contacts:{room:string; name:string; kind:string; address:string}[]}>()).contacts;
  };
  const db = env.INBOX_DB;
  await call("account/twin-username",b.cookie,{actor:b.id,username:"brook",previous:"brook",
    names:{displayName:"Brook Lee",twinName:"Scout"}});
  await call("rooms",a.cookie,{id:room,kind:"group",title:"Design"});
  expect((await call("rooms/"+room+"/invite",a.cookie,{email:"@brook"},{INBOX_GENERATED_ANSWER:"1"})).ok).toBe(true);
  expect(await contacts(a.cookie)).toEqual([]);
  await call("rooms/"+room+"/accept",b.cookie,{});
  expect(await contacts(a.cookie)).toEqual(expect.arrayContaining([
    {room,kind:"person",address:"@brook",name:"Brook Lee"},
    {room,kind:"twin",address:"@AITwin.brook",name:"Scout"},
  ]));
  await db.prepare("INSERT INTO inbox_bots(id,owner,name) VALUES(?,?,'Design bot')").bind(bot,a.id).run();
  await db.prepare("INSERT INTO inbox_room_bots(room,bot,owner) VALUES(?,?,?)").bind(room,bot,a.id).run();
  expect(await contacts(c.cookie)).toEqual([]);
  expect(await contacts(b.cookie)).toContainEqual({room,kind:"bot",name:"Design bot",address:null});
  expect(JSON.stringify(await contacts(b.cookie))).not.toContain("example.test");
  await db.prepare("INSERT INTO inbox_blocks(person,sender,private_contact) VALUES(?,?,1)").bind(b.id,a.id).run();
  expect(await contacts(b.cookie)).toEqual([]);
  expect(await contacts(a.cookie)).toEqual([{room,kind:"bot",name:"Design bot",address:null}]);
  await db.prepare("DELETE FROM inbox_blocks WHERE person=? AND sender=?").bind(b.id,a.id).run();
  await db.prepare("DELETE FROM inbox_room_bots WHERE bot=?").bind(bot).run();
  expect((await contacts(b.cookie)).some(c=>c.kind==="bot")).toBe(false);
  await db.prepare("UPDATE inbox_members SET join_as='twin' WHERE person=? AND room=?").bind(b.id,room).run();
  expect(await contacts(a.cookie)).toEqual([{room,kind:"twin",address:"@AITwin.brook",name:"Scout"}]);
  await db.prepare("DELETE FROM inbox_members WHERE person=? AND room=?").bind(b.id,room).run();
  expect(await contacts(a.cookie)).toEqual([]);
  expect(await contacts(b.cookie)).toEqual([]);
});
