import { it, expect, vi } from "vitest";
import { sharedAccount } from "./shared-account.mjs";
import { accountIssuer as issuer } from "./account-sign-in.mjs";

const email = "qa@example.test", attempt = "12345678-1234-4234-b234-0123456789ab";
const grant = { code: "ABCDE00123", secret: "a".repeat(64) };
function fixture() {
  const storage = { fetch:vi.fn(), cookies:{ get:vi.fn().mockResolvedValue([]) },clearStorageData:vi.fn() };
  const http = vi.fn(), check = vi.fn(async () => "proof");
  const account = sharedAccount(issuer, () => storage);
  storage.fetch.mockResolvedValueOnce(Response.json(grant));
  const login = (action, fields={}) => account.direct({attempt, action, ...fields}, {check,http,language:"vi"});
  function reply(payload,status=200) {
    http.mockImplementationOnce(async url => Object.defineProperty(Response.json(payload,{status}),"url",{value:url}));
  }
  function approve(address = email) {
    storage.fetch.mockImplementationOnce(async () => {
      storage.cookies.get.mockResolvedValue([{}]);
      return Response.json({});
    }).mockResolvedValueOnce(Response.json({user:{id:"one",email:address,emailVerified:true}, session:{userId:"one"}}));
  }
  return {storage,http,check,login,reply,approve,account};
}

it("delivers a code and verifies the partition without a manual browser handoff", async () => {
  const {login,reply,check,http,approve,storage} = fixture();
  reply({success:true});
  expect(await login("email",{email})).toBe("email");
  expect(http.mock.calls[0][0]).toBe(issuer+"/api/auth/mobile/send-code");
  expect(http.mock.calls[0][1].headers["x-startupbot-challenge"]).toBe("proof");
  reply({ok:true});
  approve();
  expect(await login("confirm",{value:"01234567"})).toBe("ok");
  expect(check).toHaveBeenCalledTimes(1);
  expect(http.mock.calls[1][0]).toBe(issuer+"/api/auth/mobile/confirm");
  expect(JSON.parse(http.mock.calls[1][1].body)).toEqual({ email, device:grant.code, secret:grant.secret, otp:"01234567" });
  expect(storage.fetch.mock.calls.map(([url])=>url)).toEqual(["/v1/device/start","/v1/device/poll","/api/auth/get-session"].map(p=>issuer+p));
});

it("requires the second factor and never resubmits a password to retry a pending poll",async () => {
  const {login,reply,check,http,storage,approve} = fixture();
  expect(await login("password",{email})).toBe("password");
  reply({challenge:"totp"});
  expect(await login("confirm",{value:"test only"})).toBe("factor");
  expect(await login("confirm",{value:"test only"})).toBe("code");
  reply({ok:true});
  storage.fetch.mockResolvedValueOnce(Response.json({},{status:202}));
  expect(await login("confirm",{value:"test only",factor:"000001"})).toBe("pending");
  approve();
  expect(await login("confirm")).toBe("ok");
  expect(check).toHaveBeenCalledTimes(2);
  expect(http).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(storage.fetch.mock.calls)).not.toContain("test only");
  expect(await login("confirm")).toBe("deviceExpired");
});

it("rejects a different account and scopes each attempt to the pinned issuer",async () => {
  expect(sharedAccount("https://example.test", () => ({})).direct).toBeUndefined();
  const {login,reply,storage,approve,http} = fixture();
  await login("password",{email});
  expect(await login("confirm",{attempt:"a".repeat(36),value:"test"})).toBe("deviceExpired");
  expect(http).not.toHaveBeenCalled();
  reply({ok:true});
  approve("different@example.test");
  expect(await login("confirm",{value:"test"})).toBe("deviceExpired");
  expect(storage.clearStorageData).toHaveBeenCalledOnce();
});

it.each(["email", "password"])("restores device memory only after cancelling the matching %s attempt", async action => {
  const {login,reply,account} = fixture();
  if (action === "email") reply({success:true});
  expect(await account.localOwner()).toBe("device");
  expect(await login(action,{email})).toBe(action);
  await login("cancel",{attempt:"a".repeat(36)});
  expect(await account.localOwner()).toBeNull();
  await login("cancel");
  expect(await account.localOwner()).toBe("device");
});

it("does not install a stale grant after cancellation while decoding the response", async () => {
  const {account,login,storage} = fixture();
  let release;
  storage.fetch.mockReset().mockResolvedValueOnce({
    status:200, json:()=>new Promise(resolve=>{release=resolve;}),
  });
  const pending = login("password",{email});
  await vi.waitFor(()=>expect(release).toBeDefined());
  await login("cancel");
  release(grant);
  expect(await pending).not.toBe("password");
  expect(await account.localOwner()).toBe("device");
});

it("cancels before a delayed human check can post a code request",async () => {
  const {login,check,http,account} = fixture();
  let release;
  check.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  const pending=login("email",{email});
  await vi.waitFor(()=>expect(check).toHaveBeenCalled());
  expect(await login("cancel")).toBe("cancelled");
  release("proof");
  expect(await pending).not.toBe("email");
  expect(http).not.toHaveBeenCalled();
  expect(await account.localOwner()).toBe("device");
});

it("keeps the original grant when resending is limited", async () => {
  const {login,reply,storage,approve} = fixture();
  reply({success:true});
  expect(await login("email",{email})).toBe("email");
  reply({},429);
  expect(await login("email",{email})).toBe("signInLimited");
  expect(storage.fetch).toHaveBeenCalledOnce();
  reply({ok:true});
  approve();
  expect(await login("confirm",{value:"01234567"})).toBe("ok");
});

it("lets the user re-enter a lost approval after an unapproved poll", async () => {
  const {login,reply,http,storage,approve} = fixture();
  await login("password",{email});
  http.mockRejectedValueOnce(Error("offline"));
  storage.fetch.mockResolvedValueOnce(new Response(null,{status:202}))
    .mockResolvedValueOnce(new Response(null,{status:202}));
  expect(await login("confirm",{value:"test"})).toBe("reenter");
  expect(http).toHaveBeenCalledOnce();
  reply({ok:true});
  approve();
  expect(await login("confirm",{value:"explicit retry"})).toBe("ok");
});

it.each([202, 429])("releases memory on cancellation after an unissued %i poll", async status => {
  const {login,reply,storage,account} = fixture();
  await login("password",{email});
  reply({ok:true});
  storage.fetch.mockResolvedValueOnce(new Response(null,{status}));
  expect(await login("confirm",{value:"test"})).toBe("pending");
  expect(await account.localOwner()).toBeNull();
  await login("cancel");
  expect(await account.localOwner()).toBe("device");
});

it.each([202, 429])("keeps memory locked if a lost poll preceded a %i retry", async status => {
  const {login,reply,storage,account} = fixture();
  await login("password",{email});
  reply({ok:true});
  storage.fetch.mockRejectedValueOnce(Error("connection lost")).mockResolvedValueOnce(new Response(null,{status}));
  expect(await login("confirm",{value:"test"})).toBe("pending");
  expect(await login("confirm")).toBe("pending");
  await login("cancel");
  expect(await account.localOwner()).toBeNull();
});

it("propagates a dismissal into an in-flight poll",async () => {
  const {login,reply,storage,account} = fixture();
  await login("password",{email});
  reply({ok:true});
  let signal;
  storage.fetch.mockImplementationOnce((_,opts)=>new Promise((_,reject)=>{
    signal=opts.signal;
    signal.addEventListener("abort",()=>reject(Error("dismissed")));
  }));
  const result=login("confirm",{value:"test"});
  await vi.waitFor(()=>expect(signal).toBeDefined());
  await login("cancel");
  expect(signal.aborted).toBe(true);
  expect(await result).toBe("cancelled");
  expect(await account.localOwner()).toBeNull();
});

it("rechecks a late approval without requesting the password twice", async () => {
  const {login,http,storage,approve} = fixture();
  await login("password",{email});
  http.mockRejectedValueOnce(Error("lost"));
  storage.fetch.mockResolvedValueOnce(new Response(null,{status:202}));
  approve();
  expect(await login("confirm",{value:"test"})).toBe("ok");
  expect(http).toHaveBeenCalledOnce();
});

it("reconciles the committed partition when dismissed during a failed session read",async () => {
  const {login,reply,storage} = fixture();
  await login("password",{email});
  reply({ok:true});
  let fail;
  storage.fetch.mockImplementationOnce(async () => {
    storage.cookies.get.mockResolvedValue([{}]);
    return Response.json({});
  }).mockImplementationOnce(()=>new Promise((_,reject)=>{fail=reject;}))
    .mockResolvedValueOnce(Response.json({user:{id:"one",email,emailVerified:true},session:{userId:"one"}}));
  const result=login("confirm",{value:"test"});
  await vi.waitFor(()=>expect(fail).toBeDefined());
  await login("cancel");
  fail(Error("unavailable"));
  expect(await result).toBe("ok");
});
