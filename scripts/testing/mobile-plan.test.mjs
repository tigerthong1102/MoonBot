import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountGateway } from "../../electron/account-sign-in.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const status = "/api/mobile-plan/status", draft = "/api/mobile-plan/draft";
const model = "openrouter/auto";
const grant = { ready:true, plan:"starter", models:[model], remaining:92, ends:4102444800000 };
const ndjson = "application/x-ndjson";
const generation = "x-startupbot-history-generation";
const message = () => ({ model, stream:true, text:"Hello", id:randomUUID() });
const stream = body => new Response(body, { headers:{ "content-type":ndjson + "; charset=utf-8" } });
let fixture, mobile, billing;

async function signIn(name) {
  const email = name + "@example.test";
  await fixture.call("/code", null, { email });
  const response = await fixture.call("/login", null, { client:"companion", desktopDrafts:"deny", email, otp:"12345678" });
  expect(response.status).toBe(200);
  const { token } = await response.json();
  expect(token).toMatch(/^sb_mobile_/);
  return token;
}

function post(path, body = {}, headers = {}, token = mobile) {
  return fetch(fixture.url + path, {
    method:"POST", body:JSON.stringify(body),
    headers:{ authorization:"Bearer " + token, "content-type":"application/json", [generation]:"0", ...headers },
  });
}

beforeEach(async () => {
  fixture = await startMobileFixture({ mobileOrigin:accountGateway, mobilePlus:true });
  billing = fixture.behavior.mobilePlan = vi.fn(() => Response.json(grant));
  mobile = await signIn("alice");
});
afterEach(async () => { await fixture.close(); });

it("forwards status only under each companion's verified issuer session", async () => {
  const bob = await signIn("bob");
  for (const [owner, token] of [["alice", mobile], ["bob", bob]]) {
    const response = await post(status, {}, { "x-other":"local-only" }, token);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.json()).toEqual(grant);
    const [url, body, init] = billing.mock.lastCall;
    expect(url.href).toBe("https://billing.startupbot.ai/v1/plan/status");
    expect(body).toEqual({});
    expect(init).toMatchObject({ method:"POST", credentials:"omit", cache:"no-store", redirect:"error" });
    const headers = new Headers(init.headers);
    expect([...headers.keys()].sort()).toEqual(["accept","authorization","content-type"]);
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("content-type")).toBe("application/json");
    const issuer = headers.get("authorization").slice(7);
    expect(issuer).not.toBe(token);
    expect(fixture.tokens.get(issuer)?.id).toBe(owner);
    expect(JSON.stringify(init)).not.toContain(token);
    expect((await post(status, {}, {}, issuer)).status).toBe(401);
  }
  expect(billing).toHaveBeenCalledTimes(2);
  expect(fixture.generations).toHaveLength(0);
});

it("requires the approved issuer, native-only request and enabled service", async () => {
  for (const [key, value] of [["mobilePlus",false], ["reviewAccounts",true], ["zaloLive",true]]) {
    const original = fixture.settings[key];
    fixture.settings[key] = value;
    expect((await post(status)).status).toBe(404);
    fixture.settings[key] = original;
  }
  expect((await post(status + "?source=browser")).status).toBe(404);
  for (const headers of [{ origin:accountGateway }, { cookie:"web=fixture" }, { "content-type":"text/plain" }])
    expect((await post(status, {}, headers)).status).toBe(403);
  expect((await post(status, { account:"bob" })).status).toBe(400);
  expect(billing).not.toHaveBeenCalled();
  // The gateway binds issuer identity to its database on first launch.
  await fixture.close();
  fixture = await startMobileFixture();
  fixture.settings.mobilePlus = true;
  fixture.behavior.mobilePlan = billing;
  mobile = await signIn("alice");
  expect((await post(status)).status).toBe(404);
  expect(billing).not.toHaveBeenCalled();
});

it("does not send prompts or identity fields at preparation time", async () => {
  const prepare = { prepare:true, model };
  billing.mockImplementation(() => Response.json({ prepared:true }));
  const result = await post(draft, prepare);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ prepared:true });
  const [url, body, init] = billing.mock.lastCall;
  expect(url.href).toBe("https://billing.startupbot.ai/v1/plan/draft");
  expect(body).toEqual(prepare);
  expect(new Headers(init.headers).get("accept")).toBe("application/json");
  for (const invalid of [{ ...prepare, text:"not yet" }, { ...message(), stream:false },
    { ...message(), chatScope:"invalid" }, { ...message(), token:"foreign" }, { ...message(), history:[{ question:"q", answer:"a", account:"bob" }] }])
    expect((await post(draft, invalid)).status).toBe(400);
  expect(billing).toHaveBeenCalledTimes(1);
});

it("forwards whole UTF-8 histories up to 65536 serialized bytes and streams NDJSON", async () => {
  const history = Array.from({ length:16 }, (_, n) => ({ question:"Q" + n, answer:"界".repeat(1200) }));
  const input = { ...message(), chatScope:"a".repeat(64), history };
  history[0].answer += "x".repeat(65536 - Buffer.byteLength(JSON.stringify(input)));
  expect(Buffer.byteLength(JSON.stringify(input))).toBe(65536);
  const frames = '{"text":"Hi 🌿"}\n{"done":true}\n';
  billing.mockImplementation(() => stream(frames));
  const result = await post(draft, input);
  expect(result.status).toBe(200);
  expect(result.headers.get("content-type")).toContain(ndjson);
  expect(await result.text()).toBe(frames);
  const [url, body, init] = billing.mock.lastCall;
  expect(url.href).toBe("https://billing.startupbot.ai/v1/plan/draft");
  expect(new Headers(init.headers).get("accept")).toBe(ndjson);
  expect(body).toEqual(input);
  expect(Buffer.byteLength(init.body)).toBe(65536);
  history[0].answer += "x";
  expect((await post(draft, input)).status).toBe(413);
  expect(billing).toHaveBeenCalledTimes(1);
});

it("rejects stale generations and reassigned issuer accounts before billing", async () => {
  expect((await post(status, {}, { [generation]:"1" })).status).toBe(409);
  expect((await post(draft, message(), { [generation]:"" })).status).toBe(409);
  const [issuer, user] = fixture.tokens.entries().next().value;
  fixture.tokens.set(issuer, { ...user, id:"bob" });
  expect((await post(status)).status).toBe(401);
  fixture.tokens.delete(issuer);
  expect((await post(draft, message())).status).toBe(401);
  expect(billing).not.toHaveBeenCalled();
});

it("keeps the gateway signed in after a billing 401 without returning private billing errors", async () => {
  for (const [upstream, mapped] of [[401,503], [403,403], [409,409], [429,429], [500,503]]) {
    billing.mockImplementationOnce(() => Response.json({ detail:"billing-only" }, { status:upstream }));
    const result = await post(status);
    expect(result.status).toBe(mapped);
    expect(await result.text()).not.toContain("billing-only");
  }
  expect(await (await post(status)).json()).toEqual(grant);
});

it("withholds an in-flight result after logout", async () => {
  let logout;
  billing.mockImplementationOnce(async () => {
    logout = await post("/api/auth/logout");
    return Response.json(grant);
  });
  const result = await post(status);
  expect(logout.status).toBe(200);
  expect(result.status).toBe(401);
  expect(await result.text()).not.toContain(grant.plan);
});

it("stops an active stream when this account erases its history", async () => {
  let source;
  const first = '{"text":"first"}\n';
  billing.mockImplementationOnce(() => stream(new ReadableStream({
    start(controller) {
      source = controller;
      controller.enqueue(Buffer.from(first));
    },
  })));
  const result = await post(draft, message());
  expect(result.status).toBe(200);
  const reader = result.body.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(first);
  const erased = await post("/api/mobile-history/erase", {
    account:"alice", historyGeneration:0, confirm:"erase-standalone-history",
  });
  expect(erased.status).toBe(200);
  source.enqueue(Buffer.from('{"text":"stale"}\n{"done":true}\n'));
  source.close();
  await expect(reader.read()).rejects.toThrow();
  expect((await post(status)).status).toBe(409);
  expect((await post(status, {}, { [generation]:"1" })).status).toBe(200);
});

it("forwards actual files on a paid send only and never accepts paths or a preparation payload",async()=>{
  const files={documents:["records.csv\nQ1,47"],images:[]};
  const input={...message(),attachments:files};
  billing.mockImplementation(()=>stream('{"text":"47"}\n{"done":true}\n'));
  expect((await post(draft,input)).status).toBe(200);
  expect(billing.mock.lastCall[1]).toEqual(input);
  for(const changes of [{images:["file:///private"]},{documents:["\0"]},{documents:["đ".repeat(5000)]},{path:"private"},{images:[]}])
    expect((await post(draft,{...input,attachments:changes})).status).toBe(400);
  expect((await post(draft,{prepare:true,model,attachments:files})).status).toBe(400);
  expect((await post(draft,{...input,history:[{question:"q",answer:"a".repeat(65536)}]})).status).toBe(413);
  expect(billing).toHaveBeenCalledTimes(1);
});

it("opens the selected checkout with a verified companion and no client-supplied identity", async () => {
  const route="/api/mobile-plan/handoff", request={target:"super",lang:"vi"};
  const code="e".repeat(64);
  billing.mockImplementation(() => Response.json({code}));
  for(const bad of [{...request,email:"alice@example.test"},{...request,amount:1},
    {...request,target:"invalid"},{...request,lang:""},{...request,intent:42},{...request,intent:"manage"}])
    expect((await post(route,bad)).status).toBe(400);
  expect((await post(route,request,{[generation]:"3"})).status).toBe(409);
  expect((await post(route,request,{origin:accountGateway})).status).toBe(403);
  expect(billing).not.toHaveBeenCalled();
  for(const target of ["starter","plus","pro","super","max","ultra","billing","credits"]){
    const intent=target==="max"?{intent:"upgrade:plus:2000000000123"}:target==="pro"?{intent:"buy"}:{};
    const body={...request,target,...intent};
    const reply=await post(route,body);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toContain("no-store");
    expect(await reply.json()).toEqual({code});
    const [url,sent,init]=billing.mock.lastCall;
    expect(url.href).toBe("https://billing.startupbot.ai/v1/plan/handoff");
    expect(sent).toEqual(body);
    expect(fixture.tokens.get(new Headers(init.headers).get("authorization").slice(7))?.id).toBe("alice");
    expect(JSON.stringify(init)).not.toContain(mobile);
  }
});
