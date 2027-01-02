import editorLabels from "./referral-editor.json" with {type:"json"};
import logout from "./referral-logout.json" with {type:"json"};
import referralText from "./referral-text.json" with {type:"json"};
import methods from "../../shared/friend-invites/referral-login.json" with {type:"json"};
import factors from "../../shared/friend-invites/referral-factor.json" with {type:"json"};
import editions from "../../shared/friend-invites/invitations.json" with {type:"json"};
import { portalPage } from "./referral-page.ts";
import rules from "./referral-permissions.json" with {type:"json"};
import teamText from "./referral-team.json" with { type: "json" };
import assert from "node:assert/strict";
import test from "node:test";
import { Script } from "node:vm";
import { Window } from "happy-dom";
import labels from "../../shared/friend-invites/referral-dashboard.json" with { type: "json" };
import { accountPage } from "./web.ts";

test("account pages have independent nonces and restrictive headers", async () => {
  const first = accountPage();
  const second = accountPage();
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.headers.get("referrer-policy"), "no-referrer");
  const csp = first.headers.get("content-security-policy")!;
  const nonce = csp.match(/script-src 'nonce-([^']+)'/)?.[1];
  assert.ok(nonce);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /default-src 'none'/);
  assert.notEqual(csp, second.headers.get("content-security-policy"));
  const html = await first.text();
  assert.ok(html.includes(`<script nonce="${nonce}">`));
  assert.ok(html.includes(`<style nonce="${nonce}">`));
  new Script(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1]);
});

test("a signed-in user must explicitly match and approve a device code", async () => {
  const html = await accountPage().text();
  const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1];
  const window = new Window({
    url: "https://accounts.example/account#code=ABCDEF1234",
  });
  const calls: string[] = [];
  window.fetch = (async (path: string | URL | Request) => {
    const url = String(path);
    calls.push(url);
    const body =
      url === "/api/auth/get-session"
        ? { user: { email: "test@example.com" } }
        : url === "/api/auth/security"
          ? { hasPassword: true }
          : { ok: true };
    return new window.Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof window.fetch;
  window.document.write(html.replace(/<script[^>]*>[\s\S]*?<\/script>/, ""));
  window.eval(script);
  await window.happyDOM.waitUntilComplete();
  assert.equal(window.location.hash, "");
  assert.ok(window.document.body.textContent.includes("Confirm device code"));
  assert.ok(!calls.includes("/v1/device/approve"));
  const input = window.document.querySelector('input[name="match"]');
  assert.ok(input instanceof window.HTMLInputElement);
  input.value = "BAD";
  const form = window.document.querySelector("form")!;
  form.dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await window.happyDOM.waitUntilComplete();
  assert.ok(!calls.includes("/v1/device/approve"));
  input.value = "ABCDEF1234";
  form.dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await window.happyDOM.waitUntilComplete();
  assert.equal(calls.filter((p) => p === "/v1/device/approve").length, 1);
  await window.happyDOM.close();
});

const portalFixture=(admin=true,lang="en",protectedAccount=true,linked=false)=>portalPage({admin,linked,protectedAccount,id:"fixture-id",user:{id:"self",email:"owner@startupbot.ai"},lang});

async function fixture(
  handler: (
    path: string,
    body: Record<string, string>,
  ) => { status?: number; data: unknown } | Promise<{ status?: number; data: unknown }>,
  fragment = "",
  options: { onRedirect?:(url:string)=>void; browserLanguage?:string; portal?:boolean; linked?:boolean; lang?:string; protectedAccount?:boolean; poll?: (tick:()=>Promise<void>,ms:number)=>void; savedDevice?: string; savedInvite?: string; savedRoute?: object; web?: {address:string; replies:string[]} } = {},
) {
  const window = new Window({
    url: "https://accounts.example/account" + fragment,
  });
  if (options.onRedirect) window.location.replace = url => options.onRedirect!(String(url));
  if (options.browserLanguage) Object.defineProperty(window.navigator,"language",{value:options.browserLanguage});
  if (options.portal!==undefined) window.history.replaceState(null,"",options.portal ? "/admin/ref":"/referrals");
  const calls: { path: string; body: Record<string, string> }[] = [];
  const usePortal=options.portal;
  window.fetch = (async (
    path: string | URL | Request,
    options?: RequestInit,
  ) => {
    const url = String(path);
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    assert.equal(new Headers(options?.headers).get("X-StartupBot-Web"), "1");
    assert.equal(new Headers(options?.headers).has("X-StartupBot-Challenge"), false);
    calls.push({ path: url, body });
    if (usePortal!==undefined) {
      assert.equal(url,usePortal ? "/admin/ref" : "/referrals");
      assert.equal(new Headers(options?.headers).get("x-startupbot-session"),"fixture-id");
    }
    const result = await handler(url, body);
    return new window.Response(JSON.stringify(result.data), {
      status: result.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof window.fetch;
  if (options.portal!==undefined) Object.defineProperty(window,"setInterval",{value:()=>0});
  const html = await (options.portal!==undefined ? portalFixture(options.portal,options.lang,options.protectedAccount,options.linked) : accountPage()).text();
  if (options.web) {
    const {address, replies} = options.web;
    const port = { onmessage:null as null | ((event:object)=>void), postMessage:(value:string)=>replies.push(value), close(){} };
    const peer = {};
    Object.defineProperty(window,"MessageChannel",{value:class { port1=port; port2=peer; }});
    Object.defineProperty(window,"opener",{writable:true,value:{
      postMessage(message:string,target:string,ports:unknown[]) {
        assert.equal(message,"startupbot.web.ready");
        assert.equal(target,"https://app.startupbot.ai");
        assert.equal(ports.length,1); assert.equal(ports[0],peer);
        port.onmessage?.({data:{email:address,code:"AB1234CDEF"}});
      },
    }});
  }
  if (options.poll) {
    const timer = window.setTimeout.bind(window);
    Object.defineProperty(window,"setTimeout",{value:(tick:()=>Promise<void>,ms:number) =>
      ms>=10000 ? options.poll!(tick,ms) : timer(tick,ms)});
  }
  if (options.savedRoute) window.history.replaceState(options.savedRoute, "");
  if (options.savedInvite) window.sessionStorage.setItem("startupbot.pending-invitation", options.savedInvite);
  if (options.savedDevice) window.sessionStorage.setItem("startupbot.pending-device", options.savedDevice);
  const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1];
  window.document.write(html.replace(/<script[^>]*>[\s\S]*?<\/script>/, ""));
  window.eval(script);
  const settle = () => window.happyDOM.waitUntilComplete();
  await settle();
  const click = async (label: string) => {
    const button = [...window.document.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
    assert.ok(button, `Missing button ${label}`);
    button.click();
    await settle();
  };
  const submit = async (values: Record<string, string>) => {
    const form = window.document.querySelector("form");
    assert.ok(form);
    for (const [name, value] of Object.entries(values)) {
      const input: unknown = form.querySelector(`input[name="${name}"]`);
      assert.ok(input instanceof window.HTMLInputElement);
      input.value = value;
    }
    form.dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await settle();
  };
  return { window, calls, click, submit, close: () => window.happyDOM.close() };
}

test("signup, password reset and legacy email setup use their respective endpoints", async () => {
  let signedIn = false;
  let hasPassword = false;
  const f = await fixture((path, body) => {
    if (path === "/api/auth/get-session")
      return {
        data: signedIn ? { user: { email: "test@example.com" } } : null,
      };
    if (path === "/api/auth/security") return { data: { hasPassword } };
    if (path === "/api/auth/sign-in/email-otp") {
      signedIn = true;
      hasPassword = !!body.password;
    }
    return { data: { success: true } };
  });
  await f.click("Create account");
  await f.submit({ email: "test@example.com" });
  const terms = f.window.document.querySelector('input[name="terms"]');
  assert.ok(terms instanceof f.window.HTMLInputElement);
  assert.equal(terms.required, true);
  assert.equal(terms.checked, false);
  for (const path of ["terms", "privacy"]) {
    const link = f.window.document.querySelector('a[href="https://startupbot.ai/en/' + path + '/"]');
    assert.equal(link?.getAttribute("rel"), "noopener noreferrer");
  }
  await f.submit({ code: "12345678", password: "a long test password" });
  assert.ok(!f.calls.some(c => c.path === "/api/auth/sign-in/email-otp"));
  terms.click();
  await f.submit({ code: "12345678", password: "a long test password" });
  assert.deepEqual(
    f.calls.find((c) => c.path === "/api/auth/sign-in/email-otp")?.body,
    {
      email: "test@example.com",
      otp: "12345678",
      password: "a long test password",
    },
  );
  await f.click("Sign out");
  signedIn = false;
  await f.click("Forgot password?");
  await f.submit({ email: "test@example.com" });
  await f.submit({
    code: "12345678",
    password: "another long password",
    factor: "abc123",
  });
  assert.ok(
    f.calls.some(
      (c) =>
        c.path === "/api/auth/email-otp/reset-password" &&
        c.body.code === "abc123",
    ),
  );
  await f.click("Set up with email");
  await f.submit({ email: "legacy@example.com" });
  const legacyTerms = f.window.document.querySelector('input[name="terms"]');
  assert.ok(legacyTerms instanceof f.window.HTMLInputElement);
  legacyTerms.click();
  await f.submit({ code: "12345678", password: "a long test password" });
  assert.ok(f.calls.some((c) => c.path === "/api/auth/sign-in/email-otp" && c.body.email === "legacy@example.com" && c.body.password === "a long test password"));
  await f.close();
});

test("second factor is visible and passkey errors are actionable", async () => {
  const f = await fixture((path) => {
    if (path === "/api/auth/get-session") return { data: null };
    if (path === "/api/auth/sign-in/email")
      return { data: { challenge: "totp", challengeId: "challenge" } };
    return { data: {} };
  });
  Object.defineProperty(f.window, "PublicKeyCredential", {
    value: undefined,
    configurable: true,
  });
  await f.click("Sign in with a passkey");
  assert.ok(
    f.window.document
      .querySelector("#status")
      ?.textContent.includes("Passkeys are unavailable"),
  );
  await f.submit({
    email: "test@example.com",
    password: "a long test password",
  });
  assert.ok(
    f.window.document.body.textContent.includes(
      "Enter a code from your authenticator or a recovery code",
    ),
  );
  await f.submit({ code: "123456" });
  assert.ok(
    f.calls.some(
      (c) =>
        c.path === "/api/auth/two-factor/verify" &&
        c.body.challengeId === "challenge",
    ),
  );
  await f.close();
});

test("reauthentication preserves device approval without displaying the code", async () => {
  let signedIn = true;
  let stale = true;
  const f = await fixture((path) => {
    if (path === "/api/auth/get-session")
      return {
        data: signedIn ? { user: { email: "test@example.com" } } : null,
      };
    if (path === "/api/auth/security") return { data: { hasPassword: true } };
    if (path === "/v1/device/approve" && stale)
      return { status: 403, data: { error: "reauthenticate" } };
    if (path === "/api/auth/sign-out") signedIn = false;
    if (path === "/api/auth/sign-in/email") {
      signedIn = true;
      stale = false;
    }
    return { data: { success: true } };
  }, "#code=ABCDEF1234");
  assert.ok(!f.window.document.body.textContent.includes("ABCDEF1234"));
  await f.submit({ match: "ABCDEF1234" });
  await f.click("Sign in again");
  await f.submit({
    email: "test@example.com",
    password: "a long test password",
  });
  await f.submit({ match: "ABCDEF1234" });
  assert.equal(
    f.calls.filter((c) => c.path === "/v1/device/approve").length,
    2,
  );
  assert.ok(f.window.document.body.textContent.includes("Device approved."));
  await f.close();
});

test("new password guidance rejects repeated and email-local passwords", async () => {
  const f = await fixture(path => ({ data: path === "/api/auth/get-session" ? null : {} }));
  await f.click("Create account");
  await f.submit({ email: "longusername123456@example.com" });
  const input = f.window.document.querySelector('input[name="password"]');
  assert.ok(input instanceof f.window.HTMLInputElement);
  assert.equal(input.autocomplete, "new-password");
  const meter = f.window.document.querySelector("meter");
  assert.ok(meter instanceof f.window.HTMLMeterElement);
  for (const value of ["abcabcabcabcabcabc", "longusername123456", "password123456789"]) {
    input.value = value;
    input.dispatchEvent(new f.window.Event("input"));
    assert.equal(input.validity.customError, true);
    assert.equal(meter.getAttribute("value"), "1");
  }
  input.value = "several unrelated forest lanterns";
  input.dispatchEvent(new f.window.Event("input"));
  assert.equal(input.validity.customError, false);
  assert.equal(meter.getAttribute("value"), "2");
  await f.close();
});

test("pending device approval survives reload and clears on expiration", async () => {
  const handler = (path: string) => {
    if (path === "/api/auth/get-session") return { data: { user: { email: "test@example.com" } } };
    if (path === "/api/auth/security") return { data: { hasPassword: true } };
    if (path === "/v1/device/approve") return { status: 410, data: { error: "expired" } };
    return { data: {} };
  };
  const first = await fixture(handler, "#code=ABCDEF1234");
  const savedDevice = first.window.sessionStorage.getItem("startupbot.pending-device")!;
  assert.ok(savedDevice);
  assert.equal(first.window.location.hash, "");
  await first.close();
  const reloaded = await fixture(handler, "", { savedDevice });
  assert.ok(reloaded.window.document.body.textContent.includes("Confirm device code"));
  await reloaded.submit({ match: "ABCDEF1234" });
  assert.ok(reloaded.window.document.body.textContent.includes("start a new device request"));
  assert.equal(reloaded.window.sessionStorage.getItem("startupbot.pending-device"), null);
  assert.ok(!reloaded.window.document.querySelector("form"));
  await reloaded.close();
  const expired = await fixture(handler, "", { savedDevice: JSON.stringify({ code: "ABCDEF1234", expires: 1 }) });
  assert.equal(expired.window.sessionStorage.getItem("startupbot.pending-device"), null);
  assert.ok(expired.window.document.body.textContent.includes("Device request expired"));
  await expired.close();
});

test("late sign-in responses cannot replace the recovery page", async () => {
  let resolveLogin!: (value: { data: unknown }) => void;
  const pending = new Promise<{ data: unknown }>(resolve => { resolveLogin = resolve; });
  const f = await fixture(path => path === "/api/auth/sign-in/email" ? pending :
    { data: path === "/api/auth/get-session" ? null : {} });
  const form = f.window.document.querySelector("form")!;
  form.dispatchEvent(new f.window.Event("submit", { bubbles: true, cancelable: true }));
  const forgot = [...f.window.document.querySelectorAll("button")].find(b => b.textContent === "Forgot password?")!;
  forgot.click();
  resolveLogin({ data: { challenge: "email-otp", challengeId: "old" } });
  await f.window.happyDOM.waitUntilComplete();
  assert.ok(f.window.document.body.textContent.includes("Reset password"));
  assert.ok(!f.window.document.body.textContent.includes("Verify this device"));
  await f.close();
});

test("language changes restore fields to their original authenticator form", async () => {
  const f = await fixture(path => ({ data: path === "/api/auth/get-session"
    ? { user: { email: "test@example.com" } } : { hasPassword: true, twoFactorEnabled: true } }));
  await f.click("Authenticator");
  const forms = [...f.window.document.querySelectorAll("form")];
  assert.equal(forms.length, 2);
  const password = forms[1].querySelector('input[name="password"]');
  const code = forms[1].querySelector('input[name="code"]');
  assert.ok(password instanceof f.window.HTMLInputElement);
  assert.ok(code instanceof f.window.HTMLInputElement);
  password.value = "second form password";
  code.value = "123456";
  await f.click("Tiếng Việt");
  const restored = [...f.window.document.querySelectorAll("form")];
  const value = (form: typeof restored[number], name: string) => {
    const input = form.querySelector(`input[name="${name}"]`);
    assert.ok(input instanceof f.window.HTMLInputElement);
    return input.value;
  };
  assert.equal(value(restored[0], "password"), "");
  assert.equal(value(restored[1], "password"), "second form password");
  assert.equal(value(restored[1], "code"), "123456");
  await f.close();
});

test("sign-in and recovery work without a human check and existing sessions remain accessible", async () => {
  const f = await fixture(path => ({ data: path === "/api/auth/get-session" ? null : {} }));
  const submit = f.window.document.querySelector('button[type="submit"]');
  assert.ok(submit instanceof f.window.HTMLButtonElement && !submit.disabled);
  assert.equal(f.window.document.querySelector("iframe, script[src]"), null);
  const passkey = [...f.window.document.querySelectorAll("button")].find(b => b.textContent === "Sign in with a passkey");
  assert.ok(passkey && !passkey.disabled);
  await f.click("Forgot password?");
  await f.submit({email: "test@example.com"});
  assert.ok(f.calls.some(c => c.path === "/api/auth/email-otp/request-password-reset"));
  await f.close();
  const signed = await fixture(path => ({ data: path === "/api/auth/get-session"
    ? { user: { email: "test@example.com" } } : path === "/v1/sessions"
      ? { sessions: [{ id: "one", current: true }] } : { hasPassword: true } }));
  await signed.click("Sessions");
  assert.ok(signed.window.document.body.textContent.includes("This session"));
  await signed.close();
});

test("reauthentication returns to trusted browsers without retrying the stale session", async () => {
  let fresh = false;
  const f = await fixture(path => {
    if (path === "/api/auth/get-session") return { data: { user: { email: "test@example.com" } } };
    if (path === "/api/auth/security") return { data: { hasPassword: true } };
    if (path === "/api/auth/trusted-devices") return fresh
      ? { data: { devices: [] } }
      : { status: 403, data: { error: "reauthenticate" } };
    if (path === "/api/auth/sign-in/email") fresh = true;
    return { data: { success: true } };
  });
  await f.click("Trusted browsers");
  assert.ok(!f.window.document.body.textContent.includes("Retry"));
  await f.click("Sign in again");
  await f.submit({ email: "test@example.com", password: "a long test password" });
  assert.equal(f.calls.filter(c => c.path === "/api/auth/trusted-devices").length, 2);
  assert.ok(f.window.document.body.textContent.includes("No trusted browsers yet."));
  await f.close();
});

test("a late legacy widget cannot interrupt signup or duplicate the email code request", async () => {
  const f = await fixture(path => ({ data: path === "/api/auth/get-session" ? null : { success: true } }));
  const win = f.window;
  const loader = win.document.createElement("script");
  loader.id = "account-verification-script";
  win.document.body.append(loader);
  await f.click("Create account");
  let count = 0;
  Object.assign(win, { turnstile: { render() { count++; return "test"; } } });
  loader.dispatchEvent(new win.Event("load"));
  await f.submit({ email: "test@example.com" });
  assert.equal(count, 0);
  assert.equal(win.document.querySelector("iframe, script[src], #turnstile"), null);
  const requests = f.calls.filter(c => c.path === "/api/auth/email-otp/send-verification-otp");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.email, "test@example.com");
  assert.ok(win.document.querySelector('input[name="code"]'));
  await f.close();
});

test("account security shows the current enrollment level and next step", async () => {
  for (const [hasPassword, twoFactorEnabled, level] of [
    [false, false, 1], [true, false, 2], [true, true, 3],
  ] as const) {
    const f = await fixture(path => ({ data: path === "/api/auth/get-session"
      ? { user: { email: "test@example.com" } } : { hasPassword, twoFactorEnabled } }));
    assert.ok(f.window.document.body.textContent.includes("Protection " + level + " of 3"));
    await f.close();
  }
});

test("an app.startupbot.ai referral locks the original code and never approves a device", async () => {
  const ref = "K7N3Q8TX52";
  for (const edited of [ref, "", "T3ST543212"]) {
    const f = await fixture(() => ({ data: null }), "#ref=" + ref + "&lang=vi");
    try {
      const code = f.window.document.querySelector('input[name="ref"]');
      assert.ok(code instanceof f.window.HTMLInputElement);
      assert.equal(code.value, ref);
      assert.equal(code.readOnly, true);
      assert.equal(code.required, false);
      assert.equal(code.checkValidity(), true);
      assert.match(f.window.document.body.textContent, /Mã mời/);
      assert.deepEqual(f.calls.map(call => call.path), ["/v1/referrals","/api/auth/get-session"]);
      assert.equal(f.calls[0].body.action, "visit");
      assert.equal(f.calls[0].body.code, ref);
      assert.match(f.window.document.body.textContent, /đã che một phần/);
      await f.submit({ email: "guest@example.test", ref: edited });
      const terms = f.window.document.querySelector('input[name="terms"]');
      assert.ok(terms instanceof f.window.HTMLInputElement);
      terms.click();
      await f.submit({ code: "12345678", password: "a long test password" });
      const requests = f.calls.filter(call => call.path.includes("otp"));
      assert.equal(requests.length, 2);
      for (const call of requests) assert.equal(call.body.ref, ref);
      assert.equal(f.calls.some(c => c.path.includes("device")), false);
    } finally { await f.close(); }
  }
});

test("short invitation links resolve browser aliases and preserve explicit editions", async () => {
  for (const [browser,expected] of [["ar-EG","ar"],["ja-JP","ja"],["zh-Hant-HK","zh-tw"],["fr-FR","fr"]] as const) {
    const f=await fixture(()=>({data:null}),"#ref=K7N3Q8TX52",{browserLanguage:browser});
    try {
      const text=f.window.document.body.textContent;
      assert.ok(text.includes(referralText[expected].lockedLabel),browser);
      assert.ok(text.includes(labels[expected].notice),browser);
    } finally { await f.close(); }
  }
});

test("changing the signup language survives reload without renewing or unlocking the invitation", async () => {
  const key = "startupbot.pending-invitation";
  for (const locked of [true, false]) {
    const saved = {ref:"K7N3Q8TX52", locked, locale:"vi", expires:Date.now()+60000};
    const f = await fixture(()=>({data:null}), "", {savedInvite:JSON.stringify(saved),browserLanguage:"vi"});
    try {
      await f.click("English");
      const savedInvite = f.window.sessionStorage.getItem(key)!;
      assert.deepEqual(JSON.parse(savedInvite), {...saved, locale:"en"});
      const reload = await fixture(()=>({data:null}), "", {savedInvite,browserLanguage:"vi"});
      try {
        assert.equal(reload.window.document.documentElement.lang, "en");
        const field = reload.window.document.querySelector('input[name="ref"]');
        assert.ok(field instanceof reload.window.HTMLInputElement);
        assert.equal(field.value, saved.ref);
        assert.equal(field.readOnly, locked);
      } finally { await reload.close(); }
    } finally { await f.close(); }
  }
});

test("language changes cannot discard a pending invitation email or its confirmation", async () => {
  const ref = "K7N3Q8TX52";
  let resolveRequest!: () => void;
  const f = await fixture(async path => {
    if (!path.includes("otp")) return {data:null};
    await new Promise<void>(resolve => { resolveRequest=resolve; });
    return path.endsWith("/email-otp") ? {status:400,data:{error:"invalid_code"}} : {data:{success:true}};
  }, "#ref="+ref+"&lang=en");
  try {
    const doc = f.window.document;
    const language = doc.querySelector("button#language")!;
    for (const step of ["signup","signupCode"]) {
      const data:Record<string,string> = step==="signup" ? {email:"guest@example.test"} : {code:"12345678", password:"sample QA password"};
      if (step==="signupCode") doc.querySelector('input[name="terms"]')!.click();
      const pending = f.submit(data);
      assert.ok(language instanceof f.window.HTMLButtonElement);
      assert.equal(language.disabled, true);
      language.click();
      resolveRequest();
      await pending;
      await f.window.happyDOM.waitUntilComplete();
      assert.equal(language.disabled, false);
      assert.equal(doc.documentElement.lang, "en");
      assert.ok(doc.querySelector('input[name="code"]'));
    }
    assert.deepEqual(f.calls.filter(c=>c.path.includes("otp")).map(c=>c.body.ref), [ref,ref]);
    await f.click("Tiếng Việt");
    assert.equal(doc.documentElement.lang,"vi");
  } finally { await f.close(); }
});

test("returning to signup cannot extend a locked link or silently drop it at submission", async () => {
  const key="startupbot.pending-invitation", ref="K7N3Q8TX52",expires=Date.now()+60000;
  const f=await fixture(()=>({data:null}),"",{savedInvite:JSON.stringify({ref,locked:true,expires})});
  try {
    await f.click("Back to sign in");
    await f.click("Create account");
    assert.equal(JSON.parse(f.window.sessionStorage.getItem(key)!).expires,expires);
    f.window.eval("Date.now = () => "+(expires+1));
    await f.submit({email:"tester@example.test"});
    assert.equal(f.calls.some(c=>c.path.includes("send-verification-otp")),false);
    assert.ok(f.window.document.body.textContent.includes("Invitation expired"));
    assert.equal(f.window.sessionStorage.getItem(key),null);
  } finally { await f.close(); }
});

test("a locked invitation survives reload and sign-in navigation, never expiration or device linking", async () => {
  const ref = "34".repeat(12), key = "startupbot.pending-invitation";
  const guest = () => ({ data: null });
  const first = await fixture(guest, "#ref=" + ref + "&lang=vi");
  await first.submit({ email: "guest@example.test", ref });
  const savedInvite = first.window.sessionStorage.getItem(key)!;
  assert.ok(savedInvite && !savedInvite.includes("guest@"));
  await first.close();
  for (const action of ["reload", "return", "expired", "device"]) {
    const saved = action === "expired" ? JSON.stringify({ ref, expires: Date.now() - 1 }) : savedInvite;
    const f = await fixture(guest, action === "device" ? "#code=ABCDEF1234" : "", { savedInvite: saved });
    try {
      const input = f.window.document.querySelector('input[name="ref"]');
      if (action === "reload" || action === "return") {
        assert.ok(input instanceof f.window.HTMLInputElement);
        assert.equal(input.value, ref);
        assert.equal(input.readOnly, true);
        if (action === "return") {
          await f.click("Quay lại đăng nhập");
          await f.click("Tạo tài khoản");
          const restored = f.window.document.querySelector('input[name="ref"]');
          assert.ok(restored instanceof f.window.HTMLInputElement);
          assert.equal(restored.readOnly, true);
          assert.equal(restored.value, ref);
        }
        assert.ok(f.window.sessionStorage.getItem(key));
        continue;
      } else assert.equal(input, null);
      assert.equal(f.window.sessionStorage.getItem(key), null);
    } finally { await f.close(); }
  }
});

test("My referrals in the account menu uses the app domain without account identifiers",async()=>{
  const f=await fixture(path=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"me@example.test"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true}};
    throw Error("Unexpected request");
  });
  try {
    const doc=f.window.document;
    const report=()=>doc.querySelector<HTMLAnchorElement>("a.secondary")!;
    assert.equal(report().textContent,labels.en.dashboard);
    assert.equal(report().href,"https://app.startupbot.ai/referrals?connect=start");
    assert.equal(report().rel,"noreferrer");
    await f.click("Tiếng Việt");
    assert.equal(report().textContent,labels.vi.dashboard);
    assert.equal(report().href,"https://app.startupbot.ai/referrals?connect=start&lang=vi");
  } finally { await f.close(); }
});

test("the personal report shows its own link, masked signups, plan and opt-out", async () => {
  const link = "https://app.startupbot.ai/K7N3Q8TX52";
  const {copy,copied,copyFailed}=editions.find(e=>e.id==="vi")!.strings;
  const f = await fixture((path, body) => {
    if (path === "/api/auth/get-session") return {data:{user:{id:"self",email:"me@example.test"}}};
    if (path === "/api/auth/security") return {data:{hasPassword:true}};
    assert.equal(path, "/referrals");
    assert.equal(body.account,"self");
    assert.equal(body.lang,"vi");
    return {data:{
      labels:{...labels.vi,copy,copied,copyFailed}, link, dir:"ltr",tag:"vi",notify:true,
      totals:{joins:1,visits:9,paid:1},
      rows:[{masked:"•••ng@example.test",joined:1700000000000,plan:"plus",commission:"approved",amountCents:190}],
      rewards:{earnedCents:190,balanceCents:190,minimumCents:20000},
    }};
  }, "#referrals=vi",{portal:false,lang:"vi",protectedAccount:false});
  try {
    const doc = f.window.document;
    assert.equal(doc.querySelector(".ref-link code")?.textContent,link);
    assert.equal(doc.querySelector(".ref-link strong")?.textContent,"K7N3Q8TX52");
    const action=doc.querySelector<HTMLButtonElement>(".ref-link button")!;
    assert.ok(action.querySelector('.ref-icon-copy svg[aria-hidden="true"]'));
    assert.equal(action.textContent,"");
    assert.equal(action.getAttribute("aria-label"),copy);
    assert.equal(action.title,copy);
    const writes:string[]=[];
    Object.defineProperty(f.window.navigator,"clipboard",{value:{writeText:async(value:string)=>{
      writes.push(value);
      if (writes.length>1) throw Error("Denied");
    }}});
    action.focus();
    action.click();
    action.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(writes,[link]);
    assert.ok(action.querySelector(".ref-icon-check"));
    assert.ok(doc.activeElement===action);
    assert.equal(doc.querySelector(".ref-copy-status")?.textContent,copied);
    action.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(action.querySelector(".ref-icon-copy"));
    assert.equal(doc.querySelector(".ref-copy-status")?.textContent,copyFailed);
    assert.deepEqual([...doc.querySelectorAll(".ref-metrics strong")].map(e=>e.textContent),["9","1","1"]);
    assert.match(doc.body.textContent,/•••ng@example.test/);
    assert.match(doc.body.textContent,/Plus/);
    assert.doesNotMatch(doc.body.textContent,/Chờ xét duyệt/);
    assert.match(doc.body.textContent,/1,90/);
    assert.match(doc.body.textContent,/200,00/);
    assert.match(doc.body.textContent,/2FA/);
    assert.doesNotMatch(doc.body.textContent,/Tất cả lượt giới thiệu/);
    doc.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
    assert.equal(f.calls.at(-1)?.body.action,"notify");
    assert.equal(f.calls.at(-1)?.body.enabled,false);
  } finally { await f.close(); }
});

test("an open report uses the newly published invitation and results text when sharing", async () => {
  const link="https://app.startupbot.ai/K7N3Q8TX52";
  const invite=editions.find(e=>e.id==="en")!.strings;
  const slogan="Our new invitation";
  const shareCopy="My new result is {amount}";
  const f=await fixture((_,body)=>body.action==="card"
    ? {data:body.results ? {link,amount:"$1.90",shareCopy} : {link,slogan}}
    : {data:{labels:labels.en,link,invite,dir:"ltr",tag:"en",rows:[],
      rewards:{earnedCents:190,balanceCents:190,minimumCents:20000}}},
    "",{portal:false,lang:"en"});
  try {
    const {document,navigator}=f.window;
    const shared:unknown[]=[];
    const titles:string[]=[];
    Object.defineProperty(navigator,"share",{value:async (data:unknown)=>{shared.push(data);}});
    Object.assign(f.window,{drawReferralCard:async(_:unknown,__:unknown,copy:{title:string})=>{
      titles.push(copy.title);
      const canvas=document.createElement("canvas");
      Object.assign(canvas,{toBlob:(done:(blob:Blob)=>void)=>done(new Blob())});
      return canvas;
    }});
    for (const [selector,text] of [[".ref-title button",slogan],[".ref-results","My new result is $1.90"]]) {
      document.querySelector<HTMLButtonElement>(selector)!.click();
      await f.window.happyDOM.waitUntilComplete();
      const dialog=document.querySelector<HTMLDialogElement>(".ref-card")!;
      assert.ok(dialog.querySelector("bdi")?.parentElement?.textContent.includes(text));
      dialog.querySelector<HTMLButtonElement>("footer button.primary")!.click();
      await f.window.happyDOM.waitUntilComplete();
      assert.deepEqual(structuredClone(shared.at(-1)),{text,url:link});
      dialog.close();
      await f.window.happyDOM.waitUntilComplete();
    }
    assert.equal(titles[0],slogan);
  } finally {await f.close();}
});

test("a QR dialog without Web Share copies only its invitation link and reports clipboard errors", async () => {
  const link="https://app.startupbot.ai/K7N3Q8TX52";
  const invite=editions.find(e=>e.id==="en")!.strings;
  const {copy,copied,copyFailed}=invite;
  const f=await fixture((_,body)=>body.action==="card"
    ? {data:{link}}
    : {data:{labels:{...labels.en,copy,copied,copyFailed},link,invite,dir:"ltr",tag:"en",rows:[]}},
    "",{portal:false,lang:"en"});
  try {
    const {document,navigator}=f.window;
    const writes:string[]=[];
    Object.defineProperty(navigator,"share",{value:undefined});
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async(value:string)=>{
      writes.push(value);
      if (writes.length===1) throw Error("Denied");
    }}});
    Object.assign(f.window,{drawReferralCard:async()=>{
      const canvas=document.createElement("canvas");
      Object.assign(canvas,{toBlob:(done:(blob:Blob)=>void)=>done(new Blob())});
      return canvas;
    }});
    const launch=document.querySelector<HTMLButtonElement>(".ref-title button")!;
    launch.click();
    await f.window.happyDOM.waitUntilComplete();
    const button=document.querySelector<HTMLButtonElement>(".ref-card footer .ref-copy")!;
    assert.ok(button?.querySelector('.ref-icon-copy svg[aria-hidden="true"]'));
    assert.equal(button.textContent,"");
    assert.equal(button.title,copy);
    assert.equal(button.getAttribute("aria-label"),copy);
    const result=document.querySelector(".ref-card [role=status]")!;
    button.focus();
    button.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(result.textContent,copyFailed);
    button.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(writes,[link,link]);
    assert.equal(result.textContent,copied);
    assert.ok(button.querySelector(".ref-icon-check"));
    assert.ok(document.activeElement===button);
  } finally { await f.close(); }
});

test("direct signup leaves an editable invitation code optional and binds it to both steps", async () => {
  for (const ref of ["", "k7n3q8tx52"]) {
    const f = await fixture(() => ({data:null}));
    try {
      await f.click("Create account");
      const input = f.window.document.querySelector('input[name="ref"]');
      assert.ok(input instanceof f.window.HTMLInputElement);
      assert.equal(input.required, false);
      assert.equal(input.readOnly, false);
      assert.equal(input.value, "");
      await f.submit({email:"guest@example.test",ref});
      const terms = f.window.document.querySelector('input[name="terms"]');
      assert.ok(terms instanceof f.window.HTMLInputElement);
      terms.click();
      await f.submit({code:"12345678",password:"a long test password"});
      const otp = f.calls.filter(c => c.path.includes("otp"));
      assert.equal(otp.length,2);
      for (const call of otp) assert.equal(call.body.ref,ref ? ref.toUpperCase() : undefined);
    } finally { await f.close(); }
  }
});

test("a web fragment on its own cannot approve any device or resume a stale device",async()=>{
  const f = await fixture(path=>({data:path.endsWith("session") ? {user:{email:"owner@example.test"}} : {hasPassword:true}}),
    "#web",{savedDevice:JSON.stringify({code:"AB1234CDEF",expires:Date.now()+100000})});
  try {
    assert.match(f.window.document.body.textContent,/Your account/);
    assert.ok(!f.window.document.querySelector('input[name="match"]'));
    assert.ok(!f.calls.some(c=>c.path.includes("device")));
  } finally { await f.close(); }
});

test("web login requires the same email and an explicit confirmation over the app channel",async()=>{
  for (const action of ["confirm","mismatch","cancel"]) {
    const address = action==="mismatch" ? "other@example.test" : "owner@example.test";
    const replies:string[] = [];
    const f = await fixture(path=>({data:path.endsWith("session")
      ? {user:{email:"owner@example.test"}} : {hasPassword:true}}),"#web",{web:{address,replies}});
    try {
      const text = f.window.document.body.textContent;
      assert.doesNotMatch(text,/AB1234CDEF|Confirm device code/);
      assert.ok(!f.window.document.querySelector('input[name="match"]'));
      assert.ok(!f.calls.some(c=>c.path.includes("device")));
      const proceed = "Continue to app.startupbot.ai";
      assert.equal(text.includes(proceed),action!=="mismatch");
      await f.click(action==="confirm" ? proceed : "Cancel");
      assert.deepEqual(f.calls.filter(c=>c.path.includes("device")).map(c=>c.body),
        action==="confirm" ? [{code:"AB1234CDEF"}] : []);
      assert.deepEqual(replies,[action==="confirm" ? "approved" : "cancel"]);
    } finally { await f.close(); }
  }
});

test("leaderboard displays only the current snapshot, expands, refreshes and stops after navigation", async () => {
  let refresh: (()=>Promise<void>) | undefined;
  let count = 0;
  const f = await fixture((path, body) => {
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"me@example.test"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true}};
    assert.equal(path, "/referrals");
    assert.equal(body.account, "self");
    if (body.action==="leaders") {
      count++;
      assert.equal(body.code, undefined);
      return {data:{leaders:count>2 ? null : [1,2,3,4].map(rank=>({
        rank, alias:"ABCD000"+rank, mine:rank===2, amount:rank===1 && count===2 ? "$10.00" : "$"+(9-rank)+".00"
      }))}};
    }
    return {data:{labels:labels.en,tag:"en",dir:"ltr",ranking:true,totals:{joins:0,visits:0,paid:0},rows:[]}};
  }, "#referrals=en", {portal:false,poll(tick,ms) { assert.equal(ms,30000); refresh=tick; }});
  try {
    const doc=f.window.document;
    const list=doc.querySelector(".ref-leaders ol")!;
    assert.equal(list.children.length,4);
    assert.equal(list.querySelector("[data-mine=true] bdi")?.textContent,labels.en.you);
    assert.doesNotMatch(list.textContent,/ABCD|@/);
    assert.equal(list.querySelector(".ref-alias bdi")?.textContent,"••• 0001");
    assert.ok(list.querySelector(".ref-alias svg"));
    assert.equal(doc.querySelector(".ref-find"),null);
    assert.equal(list.getAttribute("data-expanded"),"false");
    await f.click(labels.en.more);
    assert.equal(list.getAttribute("data-expanded"),"true");
    assert.ok(refresh);
    await refresh();
    assert.equal(list.querySelector(".ref-changed strong")?.textContent,"$10.00");
    await refresh();
    assert.equal(list.children.length,0);
    assert.match(doc.querySelector(".ref-leaders")!.textContent,/Unavailable/);
    list.parentElement!.remove();
    await refresh();
    assert.equal(count,3);
  } finally { await f.close(); }
});

test("team access and read-only reporting support every dashboard language",()=>{
  assert.deepEqual(Object.keys(teamText), Object.keys(labels));
  for (const [id, strings] of Object.entries(teamText)) {
    assert.deepEqual(Object.keys(strings),Object.keys(teamText.en),id);
    for (const value of Object.values(strings)) assert.ok(value.trim(),id);
    assert.ok(strings.note.includes("@startupbot.ai") && strings.note.includes("2FA"),id);
    assert.ok(strings.api.includes("API"),id);
    for (const key of Object.keys(rules)) assert.ok(Object.hasOwn(strings,key),id+" "+key);
  }
});

test("public account pages do not ship console controls or bootstrap code",async()=>{
  const html=await accountPage().text();
  assert.doesNotMatch(html,/X-Console-Session|function teamControls|function keyControls|v1\/referrals\/summary/);
  assert.match(await portalFixture().text(),/function teamControls/);
  assert.doesNotMatch(await portalFixture(false).text(),/function teamControls|function keyControls|admin\/referrals\/summary/);
});

test("a member sees 2FA setup only with commission and no authenticator",async()=>{
  for (const [earnedCents,protectedAccount] of [[0,false],[190,false],[190,true]] as const) {
    const f=await fixture((_,body)=>{
      assert.equal(body.action,"report");
      assert.equal(body.account,"self");
      return {data:{labels:labels.en,dir:"ltr",tag:"en",totals:{joins:1,visits:2,paid:1},
        rows:[],rewards:{earnedCents,balanceCents:earnedCents,minimumCents:20000}}};
    },"",{portal:false,protectedAccount});
    try {
      const doc=f.window.document;
      assert.ok(doc.querySelector(".ref-balance"));
      assert.equal([...doc.querySelectorAll("button")].some(b=>b.textContent==="2FA"),!!earnedCents && !protectedAccount);
      assert.equal(doc.querySelector(".ref-controls,.ref-find"),null);
    } finally { await f.close(); }
  }
});

for (const mode of ["focus","mail"] as const)
test("a personal tab clears the former account after session change on "+mode,async()=>{
  let ended=false;
  const f=await fixture((path,body)=>{
    if (path==="/referrals" && body.action==="invite") return {status:401,data:{}};
    assert.equal(body.account,"self");
    if (body.action==="check") return ended ? {status:409,data:{error:"account_changed"}} : {data:{ok:true}};
    return {data:{labels:labels.en,dir:"ltr",tag:"en",totals:{joins:1,visits:2,paid:1},
      link:"https://app.startupbot.ai/K7N3Q8TX52",invite:editions[0].strings,rows:[]}};
  },"",{portal:false});
  try {
    const doc=f.window.document;
    assert.ok(doc.body.textContent.includes("K7N3Q8TX52"));
    for (const hidden of [true,false]) {
      Object.defineProperty(doc,"hidden",{value:hidden,configurable:true});
      doc.dispatchEvent(new f.window.Event("visibilitychange"));
      await f.window.happyDOM.waitUntilComplete();
      assert.equal(doc.body.hidden,hidden);
    }
    assert.equal(f.calls.at(-1)?.body.action,"check");
    ended=true;
    if (mode==="focus") f.window.dispatchEvent(new f.window.Event("focus"));
    else {
      Object.defineProperty(f.window,"AbortSignal",{value:AbortSignal});
      const input=doc.querySelector<HTMLInputElement>("#friend-email")!;
      input.value="recipient@example.test";
      input.dispatchEvent(new f.window.Event("input"));
      doc.querySelector(".ref-mail")!.dispatchEvent(new f.window.Event("submit",{cancelable:true}));
    }
    await f.window.happyDOM.waitUntilComplete();
    assert.equal(f.calls.at(-1)?.path,"/referrals");
    assert.ok(!doc.body.textContent.includes("K7N3Q8TX52"));
    assert.equal(doc.querySelector(".referrals"),null);
  } finally { await f.close(); }
});

test("staff can enter a password immediately or choose an email code in every invitation locale",async()=>{
  assert.deepEqual(Object.keys(methods).sort(),editions.map(x=>x.id).sort());
  assert.deepEqual(Object.keys(factors).sort(),editions.map(x=>x.id).sort());
  for (const edition of editions) {
    const id=edition.id as keyof typeof factors;
    const [instruction,verify,,blocked,mail,factor,subject,message]=factors[id];
    const [password,,send,,retry]=methods[id];
    assert.match(subject,/StartupBot/);
    assert.doesNotMatch(subject+message,/[<>&\r\n]/);
    const f=await fixture((_,body)=>{
      if (body.action==="sendCode") {
        assert.equal(body.lang,id);
        return {data:{challengeId:"synthetic",expiresIn:120000}};
      }
      if (body.password) {
        assert.equal(body.action,"unlock");
        assert.equal(body.password,"test-only");
        assert.equal(body.code,"123456");
        assert.equal(body.otp,undefined);
        return {status:401,data:{}};
      }
      assert.equal(body.challengeId,"synthetic");
      assert.equal(body.otp,"12345678");
      assert.equal(body.action,"unlock");
      return {status:body.code==="123456" ? 403 : 429,data:{}};
    },"",{portal:true,lang:id});
    try {
      const doc=f.window.document;
      assert.equal(doc.documentElement.lang,edition.tag);
      assert.equal(doc.querySelector("section.panel")?.dir,edition.dir);
      assert.ok(doc.body.textContent.includes(instruction));
      assert.ok(doc.body.textContent.includes(mail));
      assert.ok(doc.body.textContent.includes(factor));
      const dismiss=doc.querySelector<HTMLButtonElement>("button.ref-dismiss");
      assert.ok(dismiss && dismiss.querySelector('.ref-icon-close svg[aria-hidden="true"]'));
      assert.equal(dismiss.textContent,"");
      assert.equal(dismiss.title,edition.strings.close);
      assert.equal(dismiss.getAttribute("aria-label"),dismiss.title);
      assert.equal(doc.querySelector("button[type=submit]")?.textContent,verify);
      assert.equal(doc.querySelector("input[name=code]")?.getAttribute("pattern"),"[0-9]{6}");
      assert.equal(f.calls.length,0);
      assert.equal(doc.querySelector<HTMLInputElement>("input[name=otp]")?.disabled,true);
      assert.equal(doc.querySelector<HTMLInputElement>("input[name=password]")?.disabled,false);
      assert.equal(doc.querySelector<HTMLInputElement>("input[name=code]")?.disabled,false);
      assert.equal(doc.querySelector("button[aria-pressed=true]")?.textContent,password);
      await f.submit({password:"test-only",code:"123456"});
      assert.ok(doc.body.textContent.includes(retry));
      await f.click(mail);
      assert.equal(doc.querySelector<HTMLInputElement>("input[name=password]")?.disabled,true);
      assert.equal(doc.querySelector<HTMLInputElement>("input[name=otp]")?.disabled,false);
      await f.click(send);
      assert.equal(doc.querySelector("input[name=otp]")?.getAttribute("pattern"),"[0-9]{8}");
      await f.submit({code:"123456",otp:"12345678"});
      assert.ok(doc.body.textContent.includes(retry));
      await f.submit({code:"123457"});
      assert.ok(doc.body.textContent.includes(blocked));
      assert.equal(doc.querySelector(".referrals"),null);
    } finally { await f.close(); }
  }
});

test("pending invitation and notification writes keep the same form and cannot be duplicated by paging",async()=>{
  for (const action of ["invite","notify"]) {
    let done!:()=>void;
    const wait=new Promise<void>(resolve=>{done=resolve;});
    const f=await fixture(async(_,body)=>{
      if (body.action===action) { await wait; return {status:202,data:{accepted:true}}; }
      return {data:{labels:labels.en,dir:"ltr",tag:"en",more:true,notify:true,enrolling:action==="invite",
        totals:{joins:21,visits:22,paid:1},link:"https://app.startupbot.ai/K7N3Q8TX52",
        invite:editions[0].strings,rows:[]}};
    },"",{portal:false});
    try {
      const doc=f.window.document;
      assert.equal(!!doc.querySelector(".ref-rule"),action==="invite");
      const form=doc.querySelector(".ref-mail")!;
      const picker=doc.querySelector<HTMLSelectElement>("#ref-locale select")!;
      const next=doc.querySelector<HTMLButtonElement>(".ref-page")!;
      const field=doc.querySelector<HTMLInputElement>("#friend-email")!;
      field.value="friend@example.test";
      field.dispatchEvent(new f.window.Event("input"));
      const send=()=>form.dispatchEvent(new f.window.Event("submit",{cancelable:true}));
      if(action==="invite") send();
      else doc.querySelector<HTMLInputElement>(".ref-toggle input")!.click();
      assert.ok(picker.disabled && next.disabled);
      next.click();
      send();
      assert.ok(doc.querySelector(".ref-mail")===form);
      assert.equal(f.calls.filter(call=>call.body.action===action).length,1);
      done();
      await f.window.happyDOM.waitUntilComplete();
      assert.ok(!picker.disabled && !next.disabled);
      if(action==="invite") assert.ok(form.textContent.includes("friend@example.test"));
    } finally { done(); await f.close(); }
  }
});

test("personal and staff dashboards keep their route and localized sign out across language switches",async()=>{
  for (const admin of [false,true]) {
    const f=await fixture((_,body)=>{
      if(body.action==="enter") return {data:{proof:"fixture"}};
      const id=body.lang as keyof typeof labels;
      const {dir,tag}=editions.find(row=>row.id===id)!;
      return {data:{role:admin?"owner":"member",permissions:[],labels:{...labels[id],...(admin && {staff:teamText[id]})},
        link:"https://app.startupbot.ai/K7N3Q8TX52",totals:{visits:1,joins:1,mail:1},rows:[],dir,tag}};
    },"",{portal:admin,linked:true});
    try {
      const {document,location}=f.window;
      for(const {id,tag,dir} of editions) {
        const select=document.querySelector("select")!;
        select.value=id;
        select.dispatchEvent(new f.window.Event("change"));
        await f.window.happyDOM.waitUntilComplete();
        assert.equal(location.pathname,admin?"/admin/ref":"/referrals");
        assert.equal(location.search,id==="en"?"":"?lang="+id);
        assert.equal(document.documentElement.lang,tag);
        assert.equal(document.documentElement.dir,dir);
        assert.ok(document.body.textContent.includes(logout[id as keyof typeof logout]),id);
      }
    } finally { await f.close(); }
  }
});

test("editor failures follow the selected dashboard language, including rate limits and reauthentication",async()=>{
  let failure=500;
  const f=await fixture((_,body)=>{
    if(body.action==="enter") return {data:{proof:"fixture"}};
    if(body.action==="editCopy") return {status:failure,data:{error:failure===409?"reauthenticate":"failed"}};
    const id=body.lang as keyof typeof labels;
    const {dir,tag}=editions.find(row=>row.id===id)!;
    return {data:{role:"owner",permissions:Object.keys(rules),editor:editorLabels[id],rows:[],dir,tag,
      labels:{...labels[id],staff:teamText[id],close:"Close"}}};
  },"",{portal:true,linked:true,lang:"vi",browserLanguage:"vi"});
  try {
    const doc=f.window.document;
    for(const {id} of editions) {
      const key=id as keyof typeof methods;
      const picker=doc.querySelector<HTMLSelectElement>("#ref-locale select")!;
      picker.value=id;
      picker.dispatchEvent(new f.window.Event("change"));
      await f.window.happyDOM.waitUntilComplete();
      const section=Array.from(doc.querySelectorAll("details")).find(el=>el.textContent.includes(editorLabels[key][0]))!;
      for (const [status,text] of [[500,methods[key][4]],[429,factors[key][3]],[409,teamText[key].again]] as const) {
        failure=status;
        section.open=true;
        await f.window.happyDOM.waitUntilComplete();
        assert.equal(section.querySelector("[role=status]")?.textContent,text,id+" "+status);
        section.open=false;
        await f.window.happyDOM.waitUntilComplete();
      }
    }
  } finally {await f.close();}
});

test("owners preview localized invitation text and explicitly publish or restore it",async()=>{
  assert.deepEqual(Object.keys(editorLabels).sort(),editions.map(e=>e.id).sort());
  for (const row of Object.values(editorLabels)) {
    assert.equal(row.length,17);
    assert.ok(row.every(value=>value.trim()));
  }
  const fallback="Invitation from {sender}";
  const item={field:"subject",revision:0,value:fallback,previous:null as string|null,limit:150,token:"{sender}",fallback};
  let finish!:()=>void;
  const saving=new Promise<void>(resolve=>{finish=resolve;});
  const f=await fixture(async(_path,body)=>{
    if (body.action==="enter") return {data:{proof:"synthetic"}};
    if (body.action==="directory") return {data:{role:"owner",permissions:Object.keys(rules),editor:editorLabels.en,more:true,
      labels:{...labels.en,staff:teamText.en,close:"Close"},totals:{visits:0,joins:0,mail:0},rows:[],tag:"en",dir:"ltr"}};
    if (body.action==="publishCopy") {
      assert.equal(body.lang,"en");
      await saving;
      assert.equal(body.revision,item.revision);
      if (item.revision===2) return {data:{issue:"conflict"}};
      item.previous=item.value;
      item.value=body.value;
      item.revision++;
    }
    return {data:{fields:[item]}};
  },"",{portal:true,linked:true});
  try {
    const doc=f.window.document;
    const section=Array.from(doc.querySelectorAll("details")).find(el=>el.textContent.includes(editorLabels.en[0]))!;
    section.open=true;
    await f.window.happyDOM.waitUntilComplete();
    const area=section.querySelector("textarea")!;
    area.value="Welcome from {sender}";
    area.dispatchEvent(new f.window.Event("input"));
    assert.ok(section.querySelector(".ref-edit-preview")?.textContent.includes("alex@example.test"));
    assert.equal(item.revision,0);
    const publish=section.querySelector<HTMLButtonElement>("button.primary")!;
    const picker=doc.querySelector<HTMLSelectElement>("#ref-locale select")!;
    const next=doc.querySelector<HTMLButtonElement>(".ref-page")!;
    publish.click();
    assert.ok(picker.disabled && next.disabled);
    next.click();
    section.open=false;
    section.dispatchEvent(new f.window.Event("toggle"));
    section.open=true;
    section.dispatchEvent(new f.window.Event("toggle"));
    finish();
    await f.window.happyDOM.waitUntilComplete();
    assert.ok(area.isConnected);
    assert.ok(!picker.disabled && !next.disabled);
    assert.equal(item.value,"Welcome from {sender}");
    assert.ok(section.textContent.includes(editorLabels.en[3]));
    section.querySelector<HTMLButtonElement>("button.quiet")!.click();
    assert.equal(area.value,fallback);
    assert.equal(item.revision,1);
    publish.click();
    await f.window.happyDOM.waitUntilComplete();
    assert.equal(item.value,fallback);
    assert.equal(item.revision,2);
    area.value="Conflict test for {sender}";
    area.dispatchEvent(new f.window.Event("input"));
    publish.click();
    next.click();
    await f.window.happyDOM.waitUntilComplete();
    assert.equal(area.value,"Conflict test for {sender}");
    assert.ok(area.isConnected && !picker.disabled && !next.disabled);
    assert.ok(section.textContent.includes(editorLabels.en[6]));
    assert.equal(item.revision,2);
  } finally {await f.close();}
});

test("only owners and admins see search, countries and organization controls",async()=>{
  for (const role of ["member","mod","admin","owner"]) {
    const f=await fixture((path,body)=>{
      if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"member@example.test"}}};
      if (path==="/api/auth/security") return {data:{hasPassword:true,twoFactorEnabled:true}};
      if (body.action==="enter") return {data:{proof:"synthetic"}};
      assert.equal(body.account,"self");
      if (body.action==="directory") return {data:{
        role,permissions:role==="mod" ? ["totals"] : Object.keys(rules).filter(k=>role==="owner" || k!=="details"),
        labels:{...labels.en,staff:teamText.en,close:editions.find(e=>e.id==="en")!.strings.close},tag:"en",dir:"ltr",
        totals:{visits:1,joins:4,mail:0},
        rows:role==="mod" ? [] : [{email:"sample@example.test",code:"K7N3Q8TX52",position:1,visits:1,joins:4,mail:0}],
        ...(["owner","admin"].includes(role) && {countries:[{country:"VN",joins:3},{country:null,joins:1}]}),
      }};
      return {data:{role,admin:role==="owner" || role==="admin",link:"https://app.startupbot.ai/K7N3Q8TX52",
        labels:{...labels.en,staff:role==="member" ? undefined : teamText.en},totals:{visits:1,joins:0,paid:0},rows:[],tag:"en",dir:"ltr"}};
    },"#referrals=en",{portal:role!=="member",linked:role!=="member"});
    try {
      if (role!=="member") {
        assert.equal(f.calls[0]?.body.action,"enter");
        assert.equal(f.window.document.querySelector("input[name=code]"),null);
      }
      const root=f.window.document.body;
      assert.ok(!root.textContent.includes("Personal API"));
      assert.equal(root.querySelectorAll("#ref-locale option").length,Object.keys(labels).length);
      assert.equal(root.textContent.includes("All referrals"),role!=="member");
      const dismiss = root.querySelector<HTMLButtonElement>("button.ref-switch");
      if (role==="member") {
        assert.equal(dismiss,null);
        assert.ok(!root.textContent.includes("Organization API"));
        continue;
      }
      assert.ok(dismiss && dismiss.querySelector('.ref-icon-close svg[aria-hidden="true"]'));
      assert.equal(dismiss.textContent,"");
      assert.equal(dismiss.title,"Close");
      assert.equal(dismiss.getAttribute("aria-label"),dismiss.title);
      const elevated=role==="owner" || role==="admin";
      assert.equal(!!root.querySelector(".ref-find"),elevated);
      if (elevated) {
        const identity = root.querySelector(".ref-directory > .ref-identity")!;
        assert.equal(identity.tagName,role==="owner" ? "BUTTON" : "SPAN");
        assert.equal(identity.querySelector(".ref-rank")?.textContent,"1");
        assert.deepEqual(Array.from(identity.querySelectorAll("bdi"),node=>node.textContent),["sample@example.test","K7N3Q8TX52"]);
        assert.equal(root.querySelectorAll(".ref-directory > .ref-stat").length,3);
        const input = root.querySelector<HTMLInputElement>(".ref-find input")!;
        const label = root.querySelector<HTMLLabelElement>(".ref-find label")!;
        assert.equal(label.textContent,teamText.en.search);
        assert.equal(label.htmlFor,input.id);
        assert.equal(input.placeholder,"");
        const search=root.querySelector<HTMLButtonElement>(".ref-find button[type=submit]")!;
        assert.equal(search.getAttribute("aria-label"),label.textContent);
        assert.equal(search.title,label.textContent);
        if (role==="admin") {
          input.value="K7N3Q8TX52";
          search.focus();
          search.click();
          await f.window.happyDOM.waitUntilComplete();
          assert.ok(f.window.document.activeElement===root.querySelector(".ref-find input"));
          const reset=root.querySelector<HTMLButtonElement>(".ref-find .ref-clear")!;
          assert.equal(reset.title,teamText.en.all);
          assert.equal(reset.getAttribute("aria-label"),reset.title);
          assert.ok(reset.querySelector('.ref-icon-close svg[aria-hidden="true"]'));
          reset.focus();
          reset.click();
          await f.window.happyDOM.waitUntilComplete();
          assert.ok(f.window.document.activeElement===root.querySelector(".ref-find input"));
          assert.equal(root.querySelector(".ref-clear"),null);
          const next=root.querySelector<HTMLInputElement>(".ref-find input")!;
          assert.equal(next.value,"");
          next.focus();
          next.value="K7N3Q8TX52";
          root.querySelector<HTMLButtonElement>(".ref-find button[type=submit]")!.click();
          f.window.document.hasFocus=()=>false;
          await f.window.happyDOM.waitUntilComplete();
          assert.ok(root.querySelector(".ref-find .ref-clear"));
          assert.ok(f.window.document.activeElement===f.window.document.body);
        }
      }
      assert.equal(root.textContent.includes("Team access"),elevated);
      assert.equal(root.textContent.includes("Organization API"),elevated);
      assert.ok(!root.textContent.includes("Personal API"));
      assert.equal(!!root.querySelector(".ref-list"),role!=="mod");
      assert.equal(!!root.querySelector(".ref-regions"),elevated);
      if (role==="owner") {
        const locations=root.querySelectorAll(".ref-regions li");
        assert.equal(locations.length,2);
        assert.ok(locations[0].textContent.includes("🇻🇳"));
        assert.equal(locations[0].querySelector("small").textContent,"75%");
        assert.equal(locations[1].querySelector("bdi").textContent,teamText.en.unknown);
        const row = root.querySelector<HTMLButtonElement>("button.ref-identity")!;
        row.focus();
        row.click();
        await f.window.happyDOM.waitUntilComplete();
        const back = root.querySelector<HTMLButtonElement>("button.ref-switch")!;
        assert.equal(back.textContent,teamText.en.all);
        assert.ok(f.window.document.activeElement===back);
        back.click();
        await f.window.happyDOM.waitUntilComplete();
        const restored = root.querySelector<HTMLButtonElement>("button.ref-identity");
        assert.ok(restored && restored!==row && f.window.document.activeElement===restored);
        const heading = root.querySelector<HTMLElement>("#heading")!;
        heading.tabIndex=-1;
        restored.click();
        heading.focus();
        await f.window.happyDOM.waitUntilComplete();
        assert.equal(root.querySelector("button.ref-switch")?.textContent,teamText.en.all);
        assert.ok(f.window.document.activeElement===heading);
      }
    } finally { await f.close(); }
  }
});

for (const [status,error] of [[409,"account_changed"],[403,"forbidden"]] as const)
test(`a ${error} response clears the previous staff report and controls`,async()=>{
  const f=await fixture((path,body)=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"owner@startupbot.ai"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true,twoFactorEnabled:true}};
    if (body.action==="enter") return {data:{proof:"synthetic"}};
    if (body.action==="team") return {status,data:{error}};
    return {data:{role:"owner",permissions:Object.keys(rules),labels:{...labels.en,staff:teamText.en},tag:"en",dir:"ltr",
      totals:{visits:1,joins:0,mail:0},rows:[]}};
  },"#referrals=en",{portal:true,linked:true});
  try {
    assert.equal(f.calls[0]?.body.action,"enter");
    const root=f.window.document.body;
    const team=root.querySelector(".ref-controls")!;
    team.setAttribute("open","");
    team.dispatchEvent(new f.window.Event("toggle"));
    await f.window.happyDOM.waitUntilComplete();
    assert.ok(!root.textContent || root.textContent.includes("Your session ended"));
    assert.ok(!root.textContent.includes("owner@startupbot.ai"));
    assert.equal(root.querySelector(".referrals, .ref-controls, #ref-locale"),null);
  } finally { await f.close(); }
});

test("the first authenticator visit shows the QR directly and only reveals recovery codes after confirmation",async()=>{
  const f=await fixture((path,body)=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"member@example.test"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true,twoFactorEnabled:false}};
    if (path==="/api/auth/two-factor/prepare") return {data:{secret:"FIXTURESECRET",qr:"iVBORw0KGgo=",challengeId:"bound"}};
    assert.equal(path,"/api/auth/two-factor/confirm");
    assert.deepEqual(body,{password:"fixture pass",code:"123456",challengeId:"bound",saved:true});
    return {data:{success:true,backupCodes:["fixture-recovery"]}};
  });
  try {
    const doc=f.window.document;
    await f.click("Authenticator");
    const qr=doc.querySelector<HTMLImageElement>("img.auth-qr");
    assert.equal(qr?.getAttribute("src"),"data:image/png;base64,iVBORw0KGgo=");
    assert.equal(doc.querySelector("#setup-key")?.textContent,"FIXTURESECRET");
    assert.equal(doc.querySelector<HTMLElement>("#setup-key")?.hidden,true);
    const writes:string[]=[];
    Object.defineProperty(f.window.navigator,"clipboard",{value:{writeText:async(value:string)=>{writes.push(value);}}});
    const copyKey=doc.querySelector<HTMLButtonElement>(".copy-key")!;
    assert.equal(copyKey.textContent,"Copy setup key");
    copyKey.click();
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.deepEqual(writes,["FIXTURESECRET"]);
    assert.equal(doc.querySelector<HTMLElement>("#setup-key")?.hidden,true);
    assert.equal(doc.querySelector(".copy-key")?.textContent,"Copied");
    const download=doc.querySelector("a[download]");
    assert.equal(download?.getAttribute("download"),"StartupBot-2FA.png");
    assert.equal(download?.getAttribute("href"),qr?.getAttribute("src"));
    assert.match(doc.body.textContent,/Anyone with a copy can generate your codes/);
    const saved=()=>doc.querySelector<HTMLInputElement>("input[name=saved]")!;
    const submit=()=>doc.querySelector<HTMLButtonElement>("button[type=submit]")!;
    assert.ok(saved().required && !saved().checked && submit().disabled);
    await f.submit({password:"fixture pass",code:"123456"});
    assert.equal(f.calls.filter(row=>row.path.endsWith("/confirm")).length,0);
    saved().click();
    assert.equal(submit().disabled,false);
    saved().click();
    assert.equal(submit().disabled,true);
    saved().click();
    assert.ok(!doc.body.textContent.includes("fixture-recovery"));
    await f.click("Tiếng Việt");
    assert.ok(saved().checked && !submit().disabled);
    assert.match(doc.body.textContent,/Bạn đã lưu mã QR hoặc khóa chưa/);
    assert.equal(doc.querySelector("a[download]")?.textContent,"Tải ảnh QR");
    assert.equal(f.calls.filter(row=>row.path.endsWith("/prepare")).length,1);
    assert.ok(doc.querySelector('input[name="code"][maxlength="6"]'));
    await f.submit({password:"fixture pass",code:"123456"});
    assert.equal(doc.querySelector(".auth-qr, a[download], .save-check"),null);
    assert.ok(!doc.body.textContent.includes("FIXTURESECRET"));
    assert.ok(doc.body.textContent.includes("fixture-recovery"));
    assert.equal(doc.querySelector(".copy-key"),null);
    await f.click("Sao chép mã khôi phục");
    assert.deepEqual(writes,["FIXTURESECRET","fixture-recovery"]);
    await f.click("Quay lại tài khoản");
    await f.click("Ứng dụng xác thực");
    assert.equal(f.calls.filter(row=>row.path.endsWith("/prepare")).length,1);
    assert.ok(doc.body.textContent.includes("Ứng dụng xác thực đang bật"));
    assert.ok(!doc.body.textContent.includes("fixture-recovery"));
  } finally { await f.close(); }
});

test("saving a key manually works without downloading and a new QR needs a new acknowledgment",async()=>{
  let preview=0;
  const f=await fixture((path,body)=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"owner",email:"staff@startupbot.ai"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true,twoFactorEnabled:false}};
    if (path==="/api/auth/two-factor/prepare") return {data:{
      secret:"TESTKEY"+(++preview),qr:"iVBORw0KGgo=",challengeId:"challenge"+preview,
    }};
    assert.equal(path,"/api/auth/two-factor/confirm");
    assert.deepEqual(body,{password:"fixture pass",code:"123456",challengeId:"challenge2",saved:true});
    return {data:{success:true,backupCodes:["fixture-recovery"]}};
  });
  try {
    const doc=f.window.document;
    const check=()=>doc.querySelector<HTMLInputElement>("input[name=saved]")!;
    await f.click("Authenticator");
    check().click();
    await f.click("Back to account");
    await f.click("Authenticator");
    assert.ok(!check().checked);
    assert.equal(doc.querySelector("#setup-key")?.textContent,"TESTKEY2");
    assert.ok(doc.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled);
    Object.defineProperty(f.window.navigator,"clipboard",{value:{writeText:async()=>{throw Error("Denied");}}});
    await f.click("Copy setup key");
    assert.equal(doc.querySelector<HTMLElement>("#setup-key")?.hidden,false);
    assert.ok(doc.querySelector(".copy-hint")?.textContent.includes("copy it manually"));
    assert.equal(check().checked,false);
    await f.click("Hide key");
    assert.equal(doc.querySelector<HTMLElement>("#setup-key")?.hidden,true);
    await f.click("Show key");
    assert.equal(doc.querySelector<HTMLElement>("#setup-key")?.hidden,false);
    check().click();
    await f.submit({password:"fixture pass",code:"123456"});
    assert.ok(doc.body.textContent.includes("fixture-recovery"));
    assert.ok(!doc.body.textContent.includes("TESTKEY"));
  } finally { await f.close(); }
});

test("switching from Vietnamese to English preserves that choice on either report", async () => {
  for (const staff of [false, true]) {
    const f = await fixture(path => {
      if (path === "/api/auth/get-session") return { data: { user: { id: "qa", email: "qa@example.test" } } };
      assert.equal(path, "/api/auth/security");
      return { data: { hasPassword: true, referralStaff: staff } };
    }, "", { browserLanguage: "vi-VN" });
    try {
      await f.click("English");
      const link = f.window.document.querySelector<HTMLAnchorElement>(staff ? "a.staff-overview" : "a.secondary");
      const report = staff ? "/admin/ref" : "/referrals";
      assert.equal(link?.href, "https://app.startupbot.ai" + report + "?connect=start&lang=en");
    } finally { await f.close(); }
  }
});

test("reloading sign-in retains only the requested referral destination and language", async () => {
  for (const staff of [false,true]) for (const overview of [false,true]) {
    const route = "#referrals=vi" + (overview ? "&view=overview" : "");
    const guest = await fixture(()=>({data:null}), route+"&unrelated=value", {browserLanguage:"en-US"});
    const savedRoute = guest.window.history.state;
    try {
      assert.equal(guest.window.location.hash, "");
      assert.deepEqual({...savedRoute}, {referrals:"vi", overview});
    } finally { await guest.close(); }
    const redirects: string[] = [];
    const f = await fixture(path => path.endsWith("/get-session") ?
      {data:{user:{email:"qa@example.test"}}} : {data:{hasPassword:true,referralStaff:staff}},
      "", {savedRoute, browserLanguage:"en-US", onRedirect:url=>redirects.push(url)});
    try {
      const page = staff && overview ? "/admin/ref" : "/referrals";
      assert.deepEqual(redirects, ["https://app.startupbot.ai"+page+"?connect=start&lang=vi"]);
      assert.equal(f.window.history.state, null);
    } finally { await f.close(); }
  }
});

test("first password setup keeps the referral destination until completion or cancellation", async () => {
  for (const staff of [false,true]) for (const cancel of [false,true]) {
    const redirects: string[]=[];
    let hasPassword=false;
    function respond(path:string) {
      if (path.endsWith("/get-session")) return {data:{user:{email:"qa@example.test"}}};
      if (path.endsWith("/set-password")) hasPassword=true;
      return {data:{hasPassword,referralStaff:staff}};
    }
    const first=await fixture(respond,"#referrals=vi&view=overview");
    let savedRoute;
    try {
      await first.click("English");
      savedRoute=first.window.history.state;
    } finally { await first.close(); }
    assert.deepEqual({...savedRoute},{referrals:"en",overview:true});
    const f=await fixture(respond,"",{savedRoute,onRedirect:url=>redirects.push(url)});
    try {
      if (cancel) await f.click("Back to account");
      else await f.submit({newPassword:"a long test password",confirm:"a long test password"});
      assert.equal(f.window.history.state,null);
      const page=staff?"/admin/ref":"/referrals";
      assert.deepEqual(redirects,cancel?[]:["https://app.startupbot.ai"+page+"?connect=start&lang=en"]);
    } finally { await f.close(); }
  }
});

test("account sign-in preserves explicit English and routes only staff to the overview", async () => {
  for (const [staff, overview, route] of [
    [true, true, "/admin/ref"],
    [true, false, "/referrals"],
    [false, true, "/referrals"],
  ] as const) {
    const redirects: string[] = [];
    const f = await fixture(path => {
      if (path === "/api/auth/get-session") return { data: { user: { id: "qa", email: "qa@example.test" } } };
      assert.equal(path, "/api/auth/security");
      return { data: { hasPassword: true, referralStaff: staff } };
    }, "#referrals=en" + (overview ? "&view=overview" : ""), {
      browserLanguage: "vi-VN",
      onRedirect: url => redirects.push(url),
    });
    try {
      assert.deepEqual(redirects, ["https://app.startupbot.ai" + route + "?connect=start&lang=en"]);
    } finally { await f.close(); }
  }
});

test("the staff account menu shows the overview instead of personal referrals",async()=>{
  const f=await fixture(path=>({data:path==="/api/auth/get-session" ? {user:{id:"owner",email:"staff@startupbot.ai"}}
    : {hasPassword:true,twoFactorEnabled:true,twoFactorRequired:true,referralStaff:true}}));
  try {
    const doc=f.window.document;
    assert.equal(doc.querySelector("a.secondary"),null);
    assert.equal(doc.querySelector("a.staff-overview")?.textContent,"Referral overview");
    assert.equal(doc.querySelector<HTMLAnchorElement>("a.staff-overview")?.href,"https://app.startupbot.ai/admin/ref?connect=start");
    assert.ok(!doc.body.textContent.includes(labels.en.dashboard));
    await f.click("Tiếng Việt");
    assert.equal(doc.querySelector("a.staff-overview")?.textContent,"Tổng quan giới thiệu");
    assert.ok(!doc.body.textContent.includes(labels.vi.dashboard));
    await f.click("Ứng dụng xác thực");
    assert.equal(doc.querySelector(".auth-qr"),null);
    assert.equal(f.calls.filter(row=>row.path.endsWith("/prepare")).length,0);
  } finally { await f.close(); }
});

test("a linked staff member can sign out before unlocking the dashboard",async()=>{
  const f=await fixture((path,body)=>{
    if (body.action==="enter") return {data:{ready:false}};
    assert.equal(path,"/admin/ref");
    assert.deepEqual(body,{action:"logout",account:"self"});
    return {data:{ok:true}};
  },"",{portal:true,linked:true});
  try {
    await f.click("Sign out");
    assert.equal(f.calls.length,2);
    assert.ok(!f.window.document.body.textContent.includes("owner@startupbot.ai"));
  } finally { await f.close(); }
});

test("returning to a tab during confirmation waits for the rotated session before showing recovery codes",async()=>{
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{ finish=resolve; });
  let viewId="first";
  const f=await fixture(async path=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"member@example.test"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true,viewId}};
    if (path==="/api/auth/two-factor/prepare") return {data:{secret:"TESTKEY",qr:"iVBORw0KGgo=",challengeId:"bound"}};
    assert.equal(path,"/api/auth/two-factor/confirm");
    await pending;
    viewId="rotated";
    return {data:{success:true,viewId,backupCodes:["fixture-recovery"]}};
  });
  try {
    await f.click("Authenticator");
    const doc=f.window.document;
    const content=doc.getElementById("content")!;
    const visible=(hidden:boolean)=>{
      Object.defineProperty(doc,"hidden",{value:hidden,configurable:true});
      doc.dispatchEvent(new f.window.Event("visibilitychange"));
    };
    doc.querySelector<HTMLInputElement>("input[name=saved]")!.click();
    const submit=f.submit({password:"fixture pass",code:"123456"});
    assert.equal(f.calls.at(-1)?.path,"/api/auth/two-factor/confirm");
    const checks=()=>f.calls.filter(row=>row.path==="/api/auth/security").length;
    const before=checks();
    visible(true);
    visible(false);
    assert.ok(content.hidden);
    assert.equal(checks(),before);
    assert.ok(doc.querySelector<HTMLInputElement>("input[name=saved]")!.disabled);
    finish();
    await submit;
    await f.window.happyDOM.waitUntilComplete();
    assert.equal(checks(),before+1);
    assert.equal(content.hidden,false);
    assert.ok(content.textContent.includes("fixture-recovery"));
    assert.equal(doc.querySelector(".auth-qr, a[download]"),null);
  } finally { finish(); await f.close(); }
});

test("a still-visible window hides and rechecks recovery codes on blur and focus",async()=>{
  let viewId="before";
  const f=await fixture(path=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"member@example.test"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true,viewId}};
    if (path==="/api/auth/two-factor/prepare") return {data:{secret:"TESTKEY",qr:"iVBORw0KGgo=",challengeId:"bound"}};
    assert.equal(path,"/api/auth/two-factor/confirm");
    viewId="after";
    return {data:{success:true,viewId,backupCodes:["backup-fixture"]}};
  });
  try {
    const doc=f.window.document;
    const writes:string[]=[];
    Object.defineProperty(f.window.navigator,"clipboard",{value:{writeText:async(value:string)=>{writes.push(value);}}});
    await f.click("Authenticator");
    doc.querySelector<HTMLInputElement>("input[name=saved]")!.click();
    await f.submit({password:"fixture pass",code:"123456"});
    const copy=doc.querySelector<HTMLButtonElement>(".copy-recovery")!;
    const content=doc.getElementById("content")!;
    const fire=async (type:string)=>{
      f.window.dispatchEvent(new f.window.Event(type));
      await f.window.happyDOM.waitUntilComplete();
    };
    await fire("blur");
    assert.equal(doc.hidden,false);
    assert.equal(content.hidden,true);
    copy.click();
    assert.deepEqual(writes,[]);
    await fire("focus");
    assert.equal(content.hidden,false);
    assert.ok(content.textContent.includes("backup-fixture"));
    await fire("blur");
    viewId="different";
    await fire("focus");
    assert.equal(doc.querySelector(".copy-recovery"),null);
    assert.ok(!content.textContent.includes("backup-fixture"));
    copy.click();
    assert.deepEqual(writes,[]);
  } finally { await f.close(); }
});

test("a QR is hidden while away and cleared when the active login changes",async()=>{
  let viewId="first";
  const f=await fixture((path,body)=>{
    if (path==="/api/auth/get-session") return {data:{user:{id:"self",email:"member@example.test"}}};
    if (path==="/api/auth/security") return {data:{hasPassword:true,viewId}};
    assert.equal(path,"/api/auth/two-factor/prepare");
    assert.equal(body.viewId,"first");
    return {data:{secret:"FIXTURESECRET",qr:"iVBORw0KGgo=",challengeId:"bound"}};
  });
  try {
    await f.click("Authenticator");
    const doc=f.window.document;
    const visible=async(hidden:boolean)=>{
      Object.defineProperty(doc,"hidden",{value:hidden,configurable:true});
      doc.dispatchEvent(new f.window.Event("visibilitychange"));
      await f.window.happyDOM.waitUntilComplete();
    };
    await visible(true);
    assert.equal(doc.getElementById("content")!.hidden,true);
    await visible(false);
    assert.equal(doc.getElementById("content")!.hidden,false);
    assert.ok(doc.querySelector(".auth-qr"));
    await visible(true);
    viewId="second";
    await visible(false);
    assert.equal(doc.querySelector(".auth-qr"),null);
    assert.ok(!doc.body.textContent.includes("FIXTURESECRET"));
  } finally { await f.close(); }
});
