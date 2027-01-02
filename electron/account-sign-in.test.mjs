import { afterEach, expect, it, vi } from "vitest";
import { accountGateway as gateway, accountIssuer as issuer } from "./account-sign-in.mjs";
import { nativeAccount } from "./native-mobile-account.mjs";

const address = "alice@example.test";
const grant = {issuer, code:"ABCDEF1234", secret:"a".repeat(64)};
const approved = {token:"sb_mobile_" + "a".repeat(43), environment:{environmentId:"startupbot-mobile:" + gateway}};
const login = {value:"01234567", save:true};
const clients = [];
afterEach(() => { for (const client of clients.splice(0)) client.dispose(); });

function setup(replies, check = vi.fn(async () => "fixture")) {
  const requests = [];
  const open = vi.fn();
  const http = async (url, init) => {
    if (url === gateway + "/api/events") return new Promise(resolve => {
      init.signal.addEventListener("abort", () => resolve(new Response(null, {status:204})));
    });
    const {body, ...options} = init;
    requests.push({url,...options,body:JSON.parse(body)});
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    const response = reply instanceof Response ? reply : Response.json(reply);
    return Object.defineProperty(response,"url",{value:url});
  };
  const app = nativeAccount(gateway, vi.fn(), http, open, issuer, undefined, undefined, {check,language:"en"});
  clients.push(app);
  return {app,requests,check,open,begin:(method = "email") => app.run("beginLogin",{email:address,method})};
}

it("signs up or signs in with an email code in the app and exchanges only a scoped grant",async () => {
  const {app,begin,requests,open,check} = setup([grant,{success:true},{ok:true},approved]);
  expect(app.inApp).toBe(true);
  expect(await begin()).toEqual({step:"email",uncertain:false});
  expect(await app.run("login",{...login,value:"1234567"})).toEqual({error:"invalid"});
  expect(await app.run("login",login)).toEqual({ok:true});
  expect(requests.map(r=>r.url)).toEqual([gateway+"/mobile/device/start",issuer+"/api/auth/mobile/send-code",
    issuer+"/api/auth/mobile/confirm",gateway+"/mobile/device/poll"]);
  expect(requests[0].body).toEqual({email:address,client:"companion"});
  expect(requests[1].headers["x-startupbot-challenge"]).toBe("fixture");
  expect(requests[2].body).toEqual({device:grant.code,secret:grant.secret,email:address,otp:login.value});
  expect(requests[3].body).toEqual({client:"companion",email:address,code:grant.code,secret:grant.secret,desktopDrafts:"deny"});
  for (const r of requests) expect(r).toMatchObject({redirect:"error",credentials:"omit"});
  expect(check).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

it.each(["password","email"])("obeys server-required second factor on %s",async method => {
  const {app,begin,requests,check} = setup([grant,...(method==="email"?[{success:true}]:[]),{challenge:"totp"},{ok:true},approved]);
  const input = {...login,value:method==="email"?login.value:"example password"};
  await begin(method);
  expect(await app.run("login",input)).toEqual({step:"factor"});
  expect(await app.run("login",input)).toEqual({error:"code"});
  expect(await app.run("login",{...input,factor:"123456"})).toEqual({ok:true});
  expect(requests.at(-2).body.code).toBe("123456");
  expect(requests.at(-2).url).toBe(issuer+"/api/auth/mobile/"+(method==="email"?"confirm":"password"));
  expect(requests.filter(r=>r.url.startsWith(gateway)).map(r=>r.body)).toEqual([
    {email:address,client:"companion"},
    {client:"companion",email:address,code:grant.code,secret:grant.secret,desktopDrafts:"deny"},
  ]);
  expect(check).toHaveBeenCalledTimes(method==="password"?2:1);
});

it.each(["password", "email"])("rechecks only the approved %s grant when polling is interrupted", async method => {
  const { app, begin, requests, check } = setup([grant, ...(method === "email" ? [{success:true}] : []),
    {ok:true}, Error("offline"), new Response(null, {status:503}), approved]);
  await begin(method);
  expect(await app.run("login", {...login, value:method === "email" ? login.value : "fixture password"})).toEqual({step:"pending"});
  expect(await app.run("login", {save:true})).toEqual({step:"pending"});
  expect(await app.run("login", {save:true})).toEqual({ok:true});
  expect(check).toHaveBeenCalledTimes(1);
  expect(requests.filter(r => r.body.password || r.body.otp)).toHaveLength(1);
  const polls = requests.filter(r => r.url === gateway + "/mobile/device/poll");
  expect(polls).toHaveLength(3);
  for (const poll of polls) expect(poll.body).toEqual(polls[0].body);
});

it("discards the polling grant on Change and never hides expiry", async () => {
  const { app, begin } = setup([grant, {ok:true}, Error("offline"), grant, {ok:true}, new Response(null, {status:410})]);
  await begin("password");
  expect(await app.run("login", login)).toEqual({step:"pending"});
  await app.run("cancelLogin");
  expect(await app.run("login", {save:true})).toEqual({error:"deviceExpired"});
  await begin("password");
  expect(await app.run("login", login)).toEqual({error:"deviceExpired"});
});

it.each(["email","password"])("allows manual %s re-entry only after an unconfirmed operation stays pending", async method => {
  const {app,begin,requests}=setup([grant,...(method==="email"?[{success:true}]:[]),
    Error("lost response"),{pending:true},{pending:true},{ok:true},approved]);
  const input=method==="email"?login:{value:"fixture password",save:true};
  await begin(method);
  expect(await app.run("login",input)).toEqual({step:"pending"});
  expect(await app.run("login",{save:true})).toEqual({step:"reenter"});
  expect(requests.filter(r=>r.body.otp || r.body.password)).toHaveLength(1);
  expect(await app.run("login",{save:true})).toEqual({error:"invalid"});
  expect(await app.run("login",input)).toEqual({ok:true});
  expect(requests.filter(r=>r.body.otp || r.body.password)).toHaveLength(2);
});

it("only rechecks the same grant after a dropped confirmation", async () => {
  const {app,begin,requests} = setup([grant,{success:true},Error("lost response"),{pending:true},approved]);
  await begin();
  expect(await app.run("login",login)).toEqual({step:"pending"});
  expect(await app.run("login",{save:true})).toEqual({ok:true});
  expect(requests.filter(r=>r.body.otp)).toHaveLength(1);
  expect(requests.at(-1).body).toEqual(requests.at(-2).body);
});

it.each([[401,"code"],[410,"deviceExpired"],[429,"signInLimited"],[403,"verification"]])(
  "handles issuer status %i locally without opening another app",async (status,error) => {
    const {app,begin,open,requests} = setup([grant,{success:true},new Response(null,{status})]);
    await begin();
    expect(await app.run("login",login)).toEqual({error});
    await app.run("cancelLogin");
    expect(await app.run("login",login)).toEqual({error:"deviceExpired"});
    expect(requests).toHaveLength(3);
    expect(open).not.toHaveBeenCalled();
  });

it("does not let the gateway choose an issuer or reopen the browser flow",async () => {
  const {app,begin,requests,open,check} = setup([{...grant,issuer:"https://account.example.test"}]);
  expect(await begin()).toEqual({error:"invalid"});
  for (const op of ["browser","device","code"]) expect(await app.run(op,{email:address})).toEqual({error:"invalid"});
  expect(requests).toHaveLength(1);
  expect(check).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("coalesces double submits and discards an unfinished verification when the window closes",async () => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  const {app,begin,requests} = setup([grant],()=>{ started.resolve(); return pending.promise; });
  const first = begin();
  await started.promise;
  expect(await begin()).toEqual({error:"busy"});
  app.dispose();
  pending.resolve("fixture");
  expect(await first).toEqual({error:"expired"});
  expect(requests).toHaveLength(1);
});

it.each(["email", "password"])("stops before sending %s when the background check fails", async method => {
  const check = vi.fn(async () => { throw new Error("verification"); });
  const { app, begin, requests, open } = setup([grant], check);
  const first = await begin(method);
  const result = method === "email" ? first : await app.run("login", { ...login, value: "fixture password" });
  expect(result).toEqual({error:"verification"});
  expect(check).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(1);
  expect(requests[0].url.startsWith(gateway + "/")).toBe(true);
  expect(requests[0].body).not.toHaveProperty("password");
  expect(open).not.toHaveBeenCalled();
});
