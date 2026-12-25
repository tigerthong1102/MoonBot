import { expect, it } from "vitest";
import { call, login, origin, uuid } from "./fixtures/inbox-account";
import { invitationMessage } from "../src/inbox-invitation";
import type { InboxEnv } from "../src/personal-inbox-worker";
import languages from "../../../shared/localization/registry.json";
import copy from "../src/inbox-invitation-copy.json";

function mailbox() {
  const messages: ReturnType<typeof invitationMessage>[] = [];
  const EMAIL = { send: async (message: typeof messages[number]) => { messages.push(message); } } as unknown as InboxEnv["EMAIL"];
  return { messages, env: { EMAIL } };
}

it("renders every registered language with a fixed action, QR and official download destinations", () => {
  expect(Object.keys(copy).sort()).toEqual(languages.map(l => l.id).sort());
  const room = uuid(), token = uuid();
  for (const {id,tag,dir} of languages) {
    const row = { email: "peer@example.test", sender: "alice", locale: id, token };
    const mail = invitationMessage(origin, row, room);
    expect(mail.html).toContain('lang="' + tag + '" dir="' + dir + '"');
    expect(mail.subject).toBe(copy[id as keyof typeof copy].subject);
    expect(mail.text).toContain("@alice");
    expect(mail.html).toContain("<strong>");
    expect(mail.html).toContain('src="cid:startupbot-logo"');
    expect(mail.html.indexOf('cid:startupbot-logo')).toBeLessThan(mail.html.indexOf('<h1'));
    expect(mail.html).not.toMatch(/[.।。۔។။።։]<\/h1>/u);
    expect(mail.attachments.map(a=>a.contentId)).toEqual(["startupbot-ios","startupbot-logo"]);
    expect(mail.text).toContain(origin + "/conversation/" + room + "?lang=" + id);
    expect(mail.text).toContain("https://app.startupbot.ai/");
    expect(mail.text).toContain("https://startupbot.ai/" + (id === "zh" ? "zh-cn" : id) + "/download/");
    expect(mail.text).toContain("https://apps.apple.com/app/startupbot/id6846740770");
    expect(mail.attachments[0].content.slice(0,4)).toEqual(new Uint8Array([137,80,78,71]));
    expect(mail.html).not.toContain("{sender}");
    expect(() => invitationMessage(origin,{ ...row, sender: "<a>" },room)).toThrow();
  }
});

it("delivers once to the verified account in its saved language and permits a reply after acceptance", async () => {
  const a = await login("a@example.test",undefined,"alice");
  const b = await login("b@example.test");
  expect((await call("language", b.cookie,{ locale:"ja" })).status).toBe(200);
  const { messages,env } = mailbox(), id = uuid();
  const body = { kind:"direct",id,email:b.email,guest:{locale:"fr"} };
  for (const res of await Promise.all([call("rooms",a.cookie,body,env),call("rooms",a.cookie,body,env)]))
    expect(res.status).toBe(200);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({to:b.email,subject:copy.ja.subject});
  expect(messages[0].text).toContain("/conversation/"+id);
  expect(await (await call("rooms",b.cookie)).json()).toMatchObject({rooms:[{id,state:"pending"}]});
  expect((await call("rooms/"+id+"/accept",b.cookie,{})).status).toBe(200);
  expect((await call("rooms/"+id+"/posts",b.cookie,{kind:"text",nonce:uuid(),body:"Thanks"})).ok).toBe(true);
  expect(await (await call("rooms",a.cookie)).json()).toMatchObject({rooms:[{id,snippet:"Thanks"}]});
});

it("leaves a passive username lookup silent and does not reveal the member email to the inviter", async () => {
  const a = await login("a@example.test");
  const b = await login("peer@example.test",undefined,"brook");
  const { messages,env } = mailbox(), id = uuid();
  const body = {kind:"contact",id,target:"@brook"};
  expect((await call("rooms",a.cookie,body,env)).ok).toBe(true);
  expect(messages).toHaveLength(0);
  expect(await (await call("rooms",b.cookie)).json()).toEqual({rooms:[]});
  const res = await call("rooms",a.cookie,{...body,invite:true},env);
  expect(await res.json()).toEqual({id});
  expect(messages).toHaveLength(1);
  expect(messages[0].to).toBe(b.email);
  expect(await (await call("rooms",b.cookie)).json()).toMatchObject({rooms:[{id,state:"pending"}]});
});

it("rejects custom mail fields, localizes guests independently and withholds the group name", async () => {
  const a = await login("a@example.test");
  const b = await login("member@example.test");
  await call("language",b.cookie,{locale:"en"});
  const { messages,env } = mailbox(), id = uuid();
  const body = {kind:"group",title:"User supplied title",id,invitees:[b.email,"c@example.test"]};
  for (const guest of [{note:"Custom message"},{locale:"xx"},{url:"https://example.test"},{subject:"Custom"}])
    expect((await call("rooms",a.cookie,{...body,guest},env)).status).toBe(400);
  expect(messages).toHaveLength(0);
  expect((await call("rooms",a.cookie,{...body,guest:{locale:"fr"}},env)).ok).toBe(true);
  expect(messages).toHaveLength(2);
  expect(messages.find(m=>m.to===b.email)?.subject).toBe(copy.en.subject);
  expect(messages.find(m=>m.to==="c@example.test")?.subject).toBe(copy.fr.subject);
  for (const mail of messages) expect(mail.html).not.toContain(body.title);
  const c = await login("c@example.test");
  expect(await (await call("rooms",c.cookie)).json()).toMatchObject({rooms:[{id,state:"pending"}]});
});

it("publishes only configured native associations and redirects browsers without granting membership", async () => {
  const {default:worker} = await import("../src/personal-inbox-worker");
  const {createExecutionContext} = await import("cloudflare:test");
  const {testEnv} = await import("./fixtures/inbox-account");
  const id=uuid(), cert = Array(32).fill("A1").join(":");
  const get=(path:string)=>worker.fetch(new Request(origin+path),{...testEnv, INBOX_APPLE_TEAM:"TESTTEAM12",INBOX_ANDROID_CERT_SHA256:cert},createExecutionContext());
  const response=await get("/conversation/"+id+"?lang=en&url=https://example.test");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/?lang=en&fromMail=1#room="+id);
  expect(await (await get("/.well-known/apple-app-site-association")).json()).toMatchObject({
    applinks:{details:[{appID:"TESTTEAM12.ai.startupbot.ios",paths:["/conversation/*"]}]},
  });
  expect(await (await get("/.well-known/assetlinks.json")).json()).toMatchObject([
    {target:{package_name:"ai.startupbot.android",sha256_cert_fingerprints:[cert]}},
  ]);
  const stranger=await login("third@example.test");
  expect(await (await call("rooms",stranger.cookie)).json()).toEqual({rooms:[]});
  expect((await call("rooms/"+id+"/accept",stranger.cookie,{})).ok).toBe(false);
});
