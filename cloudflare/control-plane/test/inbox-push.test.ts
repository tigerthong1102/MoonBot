import { expect, it } from "vitest";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { call, login, origin, testEnv, uuid } from "./fixtures/inbox-account";
import { fakeProviders, pushEnv } from "./fixtures/push-providers";
import { pushRoom } from "../src/inbox-push";
import worker from "../src/personal-inbox-worker";

const ios = { v:1, platform:"apns", token:"ab".repeat(32), environment:"production" };
const android = { v:1, platform:"fcm", token:"phone:"+"f".repeat(160) };
it("requires verified Inbox sessions and configured alert providers", async () => {
  expect((await call("push-device","",ios)).status).toBe(401);
  const a = await login("a@example.test");
  expect((await call("push-device",a.cookie,ios)).status).toBe(503);
  const env = {...await pushEnv(),...testEnv};
  for (const data of [{...ios,person:"other"},{...ios,purpose:"activity"},{...ios,environment:"sandbox"},{...android,token:"invalid"}]) {
    expect((await call("push-device",a.cookie,data,env)).status).toBe(400);
  }
});

it("notifies both sessions once, never includes chat content and respects silence, expiry and logout",async()=>{
  const a = await login("a@example.test"), b = await login("b@example.test"), other = await login("b@example.test");
  const env = {...await pushEnv(),...testEnv}, provider = fakeProviders(), id=uuid();
  const push = () => pushRoom(env,id,provider.fetch);
  for (const [account,data] of [[b,ios],[other,android],[a,{...ios,token:"cd".repeat(32)}]] as const)
    expect((await call("push-device",account.cookie,data,env)).status).toBe(200);
  expect((await call("rooms",a.cookie,{kind:"direct",id,email:b.email})).ok).toBe(true);
  await Promise.all([push(),push()]);
  expect(provider.apns()).toHaveLength(1);
  expect(provider.fcm()).toHaveLength(1);
  expect(JSON.parse(provider.apns()[0].text)).toMatchObject({aps:{alert:{body:"Chat invitation"}},startupbotInboxRoom:id});
  expect(JSON.parse(provider.apns()[0].text).aps.sound).toBe("default");
  expect(JSON.parse(provider.fcm()[0].text)).toMatchObject({message:{token:android.token,data:{startupbotInboxRoom:id}}});
  expect(JSON.parse(provider.fcm()[0].text).message.android.notification).toEqual({tag:"inbox-"+id});
  expect((await call("rooms/"+id+"/accept",b.cookie,{})).ok).toBe(true);
  const send=async()=>{
    const data={kind:"text",body:"Private message",nonce:uuid()};
    expect((await call("rooms/"+id+"/posts",a.cookie,data)).ok).toBe(true);
    await push();
  };
  await send();
  expect(provider.apns()).toHaveLength(2);
  expect(provider.fcm()).toHaveLength(2);
  expect(provider.apns()[1].text).toContain("New messages");
  expect(JSON.stringify(provider.calls)).not.toContain("Private message");
  expect(JSON.stringify(provider.calls)).not.toContain(a.email);
  await env.DB.prepare("UPDATE inbox_members SET silenced=1 WHERE person=?").bind(b.id).run();
  await send();
  expect(provider.apns()).toHaveLength(2);
  expect(provider.fcm()).toHaveLength(2);
  await env.DB.prepare("UPDATE inbox_members SET silenced=0 WHERE person=?").bind(b.id).run();
  expect((await call("auth/sign-out",b.cookie,{})).ok).toBe(true);
  await send();
  expect(provider.apns()).toHaveLength(2);
  expect(provider.fcm()).toHaveLength(3);
  await env.DB.prepare("UPDATE session SET expiresAt=0 WHERE userId=?").bind(b.id).run();
  await send();
  expect(provider.fcm()).toHaveLength(3);
});

it("changes Inbox sound per device, preserving pending alerts and the old registration body", async () => {
  const a = await login("a@example.test"), b = await login("b@example.test"), tablet = await login("b@example.test");
  const env = {...await pushEnv(),...testEnv}, provider = fakeProviders(), id = uuid();
  const register = async (account: typeof b, data: typeof ios | typeof android, sound: string, sender = account.id) => {
    const ctx = createExecutionContext();
    const req = new Request(origin + "/api/push-device", {
      method:"POST", body:JSON.stringify(data), headers:{
        cookie:account.cookie, origin, "Content-Type":"application/json",
        "X-Inbox-Sender":sender, "X-Inbox-Message-Sound":sound,
      },
    });
    const result = await worker.fetch(req, env, ctx);
    await waitOnExecutionContext(ctx);
    return result.status;
  };
  expect(await register(b,ios,"on")).toBe(400);
  expect(await register(b,ios,"0",a.id)).toBe(403);
  expect(await register(b,ios,"0")).toBe(200);
  expect(await register(tablet,android,"1")).toBe(200);
  expect((await call("rooms",a.cookie,{kind:"direct",id,email:b.email})).ok).toBe(true);
  await pushRoom(env,id,provider.fetch);
  expect(JSON.parse(provider.apns()[0].text).aps).not.toHaveProperty("sound");
  expect(JSON.parse(provider.fcm()[0].text).message.android.notification.channel_id).toBe("inbox_messages_sound");
  expect((await call("rooms/"+id+"/accept",b.cookie,{})).ok).toBe(true);
  const send = async () => {
    expect((await call("rooms/"+id+"/posts",a.cookie,{kind:"text",body:"Private message",nonce:uuid()})).ok).toBe(true);
  };
  await send();
  expect(await register(b,ios,"1")).toBe(200);
  expect(await register(tablet,android,"0")).toBe(200);
  await pushRoom(env,id,provider.fetch);
  expect(JSON.parse(provider.apns()[1].text).aps.sound).toBe("default");
  expect(JSON.parse(provider.fcm()[1].text).message.android.notification.channel_id).toBe("inbox_messages_silent");
  expect(await register(b,ios,"0")).toBe(200);
  await send();
  await pushRoom(env,id,provider.fetch);
  expect(JSON.parse(provider.apns()[2].text).aps).not.toHaveProperty("sound");
  expect(JSON.stringify(provider.calls)).not.toContain("Private message");
  expect(await env.DB.prepare("SELECT count(*) n FROM inbox_push_devices").first("n")).toBe(2);
});

it("does not alert on lookup, on revoked access or for a deregistered device", async () => {
  const a=await login("a@example.test"), b=await login("b@example.test",undefined,"brook");
  const env = {...await pushEnv(),...testEnv}, provider = fakeProviders(), id=uuid();
  const push=()=>pushRoom(env,id,provider.fetch);
  expect((await call("push-device",b.cookie,ios,env)).ok).toBe(true);
  const contact={kind:"contact",id,target:"@brook"};
  expect((await call("rooms",a.cookie,contact)).ok).toBe(true);
  await push();
  expect(provider.calls).toHaveLength(0);
  expect((await call("rooms",a.cookie,{...contact,invite:true},{EMAIL:{send:async()=>({})} as unknown as typeof env.EMAIL})).ok).toBe(true);
  await push();
  expect(provider.apns()).toHaveLength(1);
  expect((await call("rooms/"+id+"/block",b.cookie,{})).ok).toBe(true);
  await push();
  expect(provider.apns()).toHaveLength(1);
  expect((await call("push-device?remove=1",b.cookie,{},env)).ok).toBe(true);
  expect(await env.DB.prepare("SELECT count(*) n FROM inbox_push_devices").first("n")).toBe(0);
});
