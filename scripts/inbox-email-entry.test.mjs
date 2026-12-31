// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({
  language:"en", languageNames:{en:"English"}, setLanguage:vi.fn(), t:key=>key,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openInbox() {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("Option", function Option(text, value) { return Object.assign(document.createElement("option"), {text,value}); });
  const page=readFileSync("cloudflare/control-plane/inbox/public/index.html","utf8");
  document.body.innerHTML=page.split("<body>")[1].split("</body>")[0];
  const address=document.getElementById("send-code"), verify=document.getElementById("verify");
  const code=verify.elements.otp;
  const first=Promise.withResolvers(), second=Promise.withResolvers();
  const requests=[], confirmations=[];
  const confirmation=Promise.withResolvers();
  vi.stubGlobal("fetch", async (path, init)=>{
    if (path==="/api/me") return Response.json({error:"unauthorized"},{status:401});
    if (path==="/api/auth/email-otp/send-verification-otp") {
      requests.push(JSON.parse(init.body));
      return requests.length===1 ? first.promise : second.promise;
    }
    if (path==="/api/auth/sign-in/email-otp") {
      confirmations.push(JSON.parse(init.body));
      return confirmation.promise.then(() => Response.json({error:"invalid_request"},{status:400}));
    }
    throw Error("Unexpected request "+path);
  });
  await import("../cloudflare/control-plane/inbox/public/inbox.js");
  await vi.advanceTimersByTimeAsync(450);
  expect(document.getElementById("signin").hidden).toBe(false);
  const email="sample@example.test";
  address.elements.email.value=email;
  return {address,verify,code,first,second,requests,confirmations,confirmation,email};
}

it.each([undefined,"87654321",""])("keeps the latest edit after a resend fails, edit=%s", async edit => {
  const {address,verify,code,first,second,requests,confirmations}=await openInbox();
  address.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  first.resolve(Response.json({}));
  await vi.advanceTimersByTimeAsync(60_001);
  code.value="01234567";
  address.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(verify.hidden).toBe(false);
  expect(code.value).toBe("");
  if (edit !== undefined) {
    for (const value of ["8",edit]) {
      code.value=value;
      code.dispatchEvent(new Event("input",{bubbles:true}));
    }
  }
  second.resolve(Response.json({error:"limited"},{status:429}));
  await vi.advanceTimersByTimeAsync(1);
  expect(code.value).toBe(edit ?? "01234567");
  expect(requests).toHaveLength(2);
  expect(confirmations).toHaveLength(0);
});

it("keeps a single email operation in flight across double submit and resend cooldown", async () => {
  const {address,verify,code,first,requests,confirmations,confirmation,email}=await openInbox();
  address.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  first.resolve(Response.json({}));
  await vi.advanceTimersByTimeAsync(59_900);
  code.value="01234567";
  verify.requestSubmit();
  verify.requestSubmit();
  await vi.advanceTimersByTimeAsync(200);
  expect(confirmations).toEqual([{email,otp:"01234567"}]);
  expect(address.elements.email.readOnly).toBe(true);
  expect(code.readOnly).toBe(true);
  expect(verify.querySelector("button").disabled).toBe(true);
  expect(address.querySelector("button").disabled).toBe(true);
  address.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(requests).toHaveLength(1);
  confirmation.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(address.elements.email.readOnly).toBe(false);
  expect(code.readOnly).toBe(false);
  expect(verify.querySelector("button").disabled).toBe(false);
  expect(address.querySelector("button").disabled).toBe(false);
  code.value="87654321";
  verify.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(confirmations).toEqual([{email,otp:"01234567"},{email,otp:"87654321"}]);
});

it("shows the code immediately, recovers a declined request and verifies only after delivery", async () => {
  const {address,verify,code,first,second,requests,confirmations,confirmation,email}=await openInbox();
  confirmation.resolve();
  for (const request of [first,second]) {
    address.requestSubmit();
    await vi.advanceTimersByTimeAsync(1);
    expect(verify.hidden).toBe(false);
    expect(document.activeElement).toBe(code);
    expect(verify.querySelector("button").disabled).toBe(true);
    expect(code.value).toBe("");
    code.value="01234567";
    verify.requestSubmit();
    address.requestSubmit();
    await vi.advanceTimersByTimeAsync(1);
    expect(confirmations).toHaveLength(0);
    request.resolve(request===first ? Response.json({error:"limited"},{status:429}) : Response.json({}));
    await vi.advanceTimersByTimeAsync(1);
    expect(address.elements.email.value).toBe(email);
    expect(verify.hidden).toBe(request===first);
  }
  expect(code.value).toBe("01234567");
  expect(requests).toEqual(Array(2).fill({email,type:"sign-in"}));
  expect(verify.querySelector("button").disabled).toBe(false);
  verify.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(confirmations).toEqual([{email,otp:"01234567"}]);
  address.elements.email.value="other@example.test";
  code.value="87654321";
  verify.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(confirmations).toHaveLength(1);
  address.elements.email.dispatchEvent(new Event("input"));
  expect(verify.hidden).toBe(true);
  expect(code.value).toBe("");
  code.value="87654321";
  expect(code.checkValidity()).toBe(true);
  verify.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(confirmations).toHaveLength(1);
  address.elements.email.value=email;
  address.elements.email.dispatchEvent(new Event("input"));
  expect(verify.hidden).toBe(false);
  expect(code.value).toBe("");
  code.value="12345678";
  verify.requestSubmit();
  await vi.advanceTimersByTimeAsync(1);
  expect(confirmations).toEqual([{email,otp:"01234567"},{email,otp:"12345678"}]);
  expect(requests).toHaveLength(2);
});
