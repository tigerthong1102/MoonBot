// @vitest-environment happy-dom
import {expect, it, vi} from "vitest";
import html from "./mobile-chat/index.html?raw";
import {accountSignIn} from "./mobile-chat/sign-in.js";

const el = id => document.getElementById(id);
function input(id, value) {
  el(id).value = value;
  el(id).dispatchEvent(new Event("input", {bubbles:true}));
}
const wait = assertion => vi.waitFor(assertion,{timeout:5000});

it.each(["email","password"])("returns to the %s input after an uncertain confirmation and clears stale fields", async method => {
  document.body.innerHTML = html.split("<body>")[1].split("<script")[0];
  const call=vi.fn().mockResolvedValueOnce({step:method}).mockResolvedValueOnce({step:"pending"})
    .mockResolvedValueOnce({step:"reenter"});
  let submitted;
  const run=work=>submitted=(async()=>{
    form.controls(true);
    try { await work(); } finally { form.controls(false); }
  })();
  const signedIn=vi.fn();
  const form=accountSignIn({el,call,run,translate:k=>k,status:vi.fn(),signedIn});
  form.controls(false);
  input("email","alice@example.test");
  const field=method==="password"?"password":"otp";
  if(method==="email"){
    el("methodChoice").click();
    await submitted;
    expect(el("otp").disabled).toBe(false);
  }
  input(field,"01234567");
  expect(el("loginButton").disabled).toBe(false);
  el("loginButton").click();
  await submitted;
  expect(el(field).hidden).toBe(true);
  expect(el("loginButton").textContent).toBe("tryAgain");
  el("loginButton").click();
  await submitted;
  expect(call).toHaveBeenCalledTimes(3);
  expect(call).toHaveBeenLastCalledWith("login",{save:true});
  expect(el(field).disabled).toBe(false);
  expect(el(field).value).toBe("");
  expect(el("email").value).toBe("alice@example.test");
  expect(el("factor").hidden).toBe(true);
  expect(signedIn).not.toHaveBeenCalled();
});

it.each([null,"123456","۰۱۲۳۴۵","０１２３４５","०१२३४५"])("signs in by password directly, with second factor %s", async factor => {
  const requireFactor = factor !== null;
  document.body.innerHTML = html.split("<body>")[1].split("<script")[0];
  el("login").hidden = false;
  const signedIn = vi.fn();
  const call = vi.fn().mockResolvedValueOnce({step:"password"})
    .mockResolvedValueOnce(requireFactor ? {step:"factor"} : {ok:true}).mockResolvedValue({ok:true});
  const run = async work => {
    form.controls(true);
    try { await work(); } finally { form.controls(false); }
  };
  const form = accountSignIn({el,call,run,translate:k=>k,status:vi.fn(),signedIn});
  form.controls(false);
  input("email","previous@example.test");
  input("password","previous password");
  input("email","alice@example.test");
  expect(el("password").value).toBe("");
  expect(el("loginButton").disabled).toBe(true);
  input("password","fixture password");
  expect(call).not.toHaveBeenCalled();
  expect(el("factor").hidden).toBe(true);
  el("loginButton").click();
  await wait(()=>expect(call).toHaveBeenCalledTimes(2));
  expect(call).toHaveBeenNthCalledWith(1,"beginLogin",{email:"alice@example.test",method:"password"});
  expect(call).toHaveBeenNthCalledWith(2,"login",{value:"fixture password",factor:"",save:true});
  if (requireFactor) {
    expect(signedIn).not.toHaveBeenCalled();
    expect(el("factor").disabled).toBe(false);
    input("factor",factor);
    el("loginButton").click();
    await wait(()=>expect(call).toHaveBeenLastCalledWith("login",{value:"fixture password",factor:factor==="123456"?factor:"012345",save:true}));
  }
  await wait(()=>expect(signedIn).toHaveBeenCalledOnce());
  expect(el("password").value+el("factor").value).toBe("");
});

it("signs in locally, syncs automatically and grants sharing only for the confirmed conversation", async () => {
  document.body.innerHTML = html.split("<body>")[1].split("<script")[0];
  vi.stubGlobal("Option",function Option(text,value,_default,selected) {
    const node = document.createElement("option");
    Object.assign(node,{text,value,selected});
    return node;
  });
  const sent = [];
  const delivery = Promise.withResolvers();
  let changed, model = "first", history = [];
  const request = vi.fn(async (op,args) => {
    if (op === "info") return {inApp:true,labels:{refresh:"Refresh",deviceLogin:"Continue",loading:"Connecting…",methodChoice:"Send code by email",sign:"Sign in",chatDisclosure:"Share with AI"},
      host:"localhost",language:"en",settingsLabel:"Settings",styles:"",toolLabels:{privacy:"Privacy"},maxMessageBytes:8192};
    if (op === "beginLogin") return delivery.promise;
    if (op === "login") return args.factor ? {ok:true} : {step:"factor"};
    if (op === "read") {
      const id = args.threadId || "a";
      return {id,viewId:id,validViews:["a","b"],messages:[...history],
        threads:["a","b"].map(key=>({id:key,title:key,model}))};
    }
    if (op === "task" && args.action === "select") return {ok:true};
    if (op === "send") { sent.push(args); return {ok:true}; }
    return {error:"invalid"};
  });
  window.account = {request,listen:fn=>{changed=fn;}};
  await import("./mobile-chat/account.js");
  await wait(()=>expect(el("login").hidden).toBe(false));
  expect(el("refresh").title).toBe("Refresh");
  expect(el("refresh").getAttribute("aria-label")).toBe("Refresh");
  expect(el("refresh").querySelector("svg[aria-hidden=true]")).toBeTruthy();
  expect(el("zaloShop").classList.contains("compact-action")).toBe(false);
  expect(el("zaloShop").querySelector("svg").getAttribute("width")).toBe("28");
  input("email","alice@example.test");
  expect([...el("login").querySelectorAll("input,button")].filter(n=>!n.closest("[hidden]")).map(n=>n.id))
    .toEqual(["email","methodChoice","password","loginButton"]);
  expect(el("methodChoice").textContent).toBe("Send code by email");
  expect(el("device").hidden).toBe(true);
  expect(el("legacyCode").hidden).toBe(true);
  input("password","fixture password");
  el("methodChoice").click();
  expect(el("password").value).toBe("");
  expect(document.activeElement).toBe(el("otp"));
  expect(el("loginButton").textContent).toBe("Connecting…");
  expect(el("status").textContent).toBe("");
  expect(el("otp").disabled).toBe(false);
  expect(request).toHaveBeenLastCalledWith("beginLogin",{email:"alice@example.test",method:"email"});
  input("otp","0001234");
  expect(el("loginButton").disabled).toBe(true);
  input("otp","٠٠٠١٢٣٤٥");
  expect(el("loginButton").disabled).toBe(true);
  el("login").requestSubmit();
  expect(request).toHaveBeenCalledTimes(2);
  delivery.resolve({step:"email"});
  await wait(()=>expect(el("loginButton").disabled).toBe(false));
  expect(document.activeElement).toBe(el("otp"));
  expect(el("otp").value).toBe("00012345");
  expect(el("loginButton").textContent).toBe("Sign in");
  el("loginButton").click();
  await wait(()=>expect(el("factor").disabled).toBe(false));
  input("factor","123456");
  el("loginButton").click();
  await wait(()=>expect(el("prompt").disabled).toBe(false));
  expect(request.mock.calls.map(([op])=>op)).toEqual(["info","beginLogin","login","login","read"]);
  expect(el("otp").value+el("password").value+el("factor").value).toBe("");
  history = [{id:"1",role:"user",text:"From another device"}];
  changed("refresh");
  await wait(()=>expect(el("transcript").textContent).toBe(history[0].text));
  expect(el("preferences").getAttribute("aria-label")).toBe("Privacy");
  expect(el("preferences").title).toBe("Privacy");
  input("prompt","My draft");
  expect(el("send").disabled).toBe(false);
  el("send").click();
  expect(el("sharePrompt").open).toBe(true);
  expect(el("sharingTitle").textContent).toBe("Privacy");
  el("notNow").click();
  expect(el("prompt").value).toBe("My draft");
  expect(el("consent").checked).toBe(false);
  expect(sent).toEqual([]);
  el("send").click();
  el("allowAndSend").click();
  await wait(()=>expect(el("refresh").disabled).toBe(false));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({text:"My draft",threadId:"a",consent:true});
  const select = async id => {
    el("threads").value=id;
    el("threads").dispatchEvent(new Event("change"));
    await wait(()=>expect(el("refresh").disabled).toBe(false));
    expect(el("threads").value).toBe(id);
  };
  await select("b");
  expect(el("consent").checked).toBe(false);
  await select("a");
  expect(el("consent").checked).toBe(true);
  el("preferences").click();
  expect(el("sharing").hidden).toBe(false);
  el("consent").click();
  expect(el("consent").checked).toBe(false);
  await select("b");
  await select("a");
  expect(el("consent").checked).toBe(false);
  el("preferences").click();
  el("consent").click();
  expect(el("consent").checked).toBe(true);
  expect(sent).toHaveLength(1);
  model = "another";
  el("refresh").click();
  await wait(()=>expect(el("consent").checked).toBe(false));
  input("prompt","Do not send");
  el("send").click();
  changed("expired");
  expect(el("sharePrompt").open).toBe(false);
  expect(sent).toHaveLength(1);
  vi.unstubAllGlobals();
  delete window.account;
});
