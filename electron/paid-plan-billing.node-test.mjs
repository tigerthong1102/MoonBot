import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { installPaidPlanChat } from "./paid-plan-chat.mjs";

const code = "12ab".repeat(16);
const user = () => ({ userId: "u1", sessionId: "session1", email: "buyer@example.test", accountToken: "fixture_token" });
const monthly = () => ({ready:true, plan:"plus", email:user().email, ends:Date.now()+60000,
  remaining:72, models:[], chatScope:"a".repeat(64), autoRenew:true});
function fixture({ response = () => Response.json({ code }), status = { ready: false }, open } = {}) {
  const handlers = {}, calls = [], opened = [];
  let owner = user();
  installPaidPlanChat({
    ipcMain: { handle: (channel, listener) => { handlers[channel] = listener; } },
    guard: (name, listener) => (event, ...args) => event.local && listener(event, ...args),
    account: () => owner,
    openExternal: open ?? (async url => { opened.push(url); }),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/status")) return typeof status === "function" ? status() : Response.json(status);
      calls.push({ url, options });
      return response();
    },
  });
  return {
    calls, opened,
    status: () => handlers["paid-plan:status"]({local:true}, true),
    set: next => { owner = next; },
    launch: (scope, target = "plus", lang = "vi", local = true) =>
      handlers["paid-plan:billing"]({local}, {scope, target, lang, url: "https://example.test"}),
  };
}

test("first purchases and upgrades use the verified owner, fixed endpoints and a browser-only code", async () => {
  for (const status of [{ready:false}, monthly()]) {
    const f = fixture({status});
    const shown = await f.status();
    assert.ok(shown.billingScope && shown.billingScope !== user().sessionId);
    assert.equal(shown.email, user().email);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.opened, []);
    for (const target of ["starter", "plus", "pro", "super", "max", "ultra", "billing", "credits"]) {
      const lang = target === "billing" ? "en" : "vi";
      if (!status.ready && target === "credits") {
        const count = f.calls.length;
        assert.equal(await f.launch(shown.billingScope, target, lang), "failed");
        assert.equal(f.calls.length, count);
        continue;
      }
      assert.equal(await f.launch(shown.billingScope, target, lang), "opened");
      const {url, options} = f.calls.at(-1);
      assert.equal(url, "https://billing.startupbot.ai/v1/plan/handoff");
      assert.equal(options.method, "POST");
      assert.equal(options.credentials, "omit");
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer " + user().accountToken);
      const intent = ["billing", "credits"].includes(target) ? {} : !status.ready ? {intent:"buy"}
        : ["starter", "plus"].includes(target) ? {} : {intent:"upgrade:plus:" + status.ends};
      assert.deepEqual(JSON.parse(options.body), { target, lang, ...intent });
      assert.equal(f.opened.at(-1), "https://app.startupbot.ai/billing/handoff#" + code);
    }
  }
});
test("billing limits native selections to the current verified subscription, pass or review state", async () => {
  for (const [change, allowed] of [
    [{autoRenew:undefined}, []], [{autoRenew:false}, ["credits"]],
    [{autoRenew:false, chatScope:undefined}, ["pro", "super", "max", "ultra"]],
    [{autoRenew:false, chatScope:undefined, plan:"pro"}, ["super", "max", "ultra"]],
    [{settling:true}, []], [{reconciling:true, settling:false, receiptReview:false}, []], [{receiptReview:true}, []],
  ]) {
    const f = fixture({status:{...monthly(), ...change}});
    const {billingScope} = await f.status();
    for (const target of ["starter", "plus", "pro", "super", "max", "ultra", "credits", "billing"]) {
      const permitted = target === "billing" || allowed.includes(target);
      assert.equal(await f.launch(billingScope, target), permitted ? "opened" : "failed", target);
    }
    assert.equal(f.calls.length, allowed.length + 1);
    assert.equal(f.opened.length, f.calls.length);
  }
});
test("an unresolved renewal invalidates earlier purchases, including a handoff still opening", async () => {
  let state = monthly();
  const reply = Promise.withResolvers();
  const f = fixture({status:() => Response.json(state), response:() => reply.promise.then(() => Response.json({code}))});
  const first = await f.status();
  const pending = f.launch(first.billingScope, "pro");
  state = {...state, autoRenew:undefined};
  const uncertain = await f.status();
  reply.resolve();
  assert.notEqual(uncertain.billingScope, first.billingScope);
  assert.notEqual(await pending, "opened");
  assert.equal(await f.launch(first.billingScope, "pro"), "sign-in");
  assert.equal(await f.launch(uncertain.billingScope, "credits"), "failed");
  assert.equal(f.opened.length, 0);
  state = {...state, autoRenew:false};
  const cancelled = await f.status();
  assert.notEqual(cancelled.billingScope, uncertain.billingScope);
  assert.equal(await f.launch(cancelled.billingScope, "credits"), "opened");
  assert.equal(await f.launch(cancelled.billingScope, "super"), "failed");
  assert.equal(f.calls.length, 2);
});
test("an expired monthly selection can open invoices but cannot become a new purchase", async t => {
  const status = monthly();
  const f = fixture({status});
  const {billingScope} = await f.status();
  t.mock.method(Date, "now", () => status.ends);
  for (const target of ["credits", "plus", "pro"]) assert.equal(await f.launch(billingScope, target), "failed");
  assert.equal(await f.launch(billingScope, "billing"), "opened");
  assert.equal(f.calls.length, 1);
});
test("refuses nonlocal senders, unsupported inputs and stale or missing sessions", async () => {
  const f = fixture();
  const { billingScope } = await f.status();
  assert.equal(await f.launch(billingScope, "starter", "en", false), false);
  for (const target of ["plans", "__proto__", "PLUS", "https://example.test", "plus#x", null]) {
    assert.equal(await f.launch(billingScope, target), "failed");
  }
  assert.equal(await f.launch(billingScope, "plus", "en-US"), "failed");
  assert.equal(await f.launch(undefined), "sign-in");
  for (const next of [null, {requiresSignIn:true}, {...user(), cleanupPending:true}, user()]) {
    f.set(next);
    assert.equal(await f.launch(billingScope), "sign-in");
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.opened.length, 0);
});
test("only an explicit verified inactive status enables a first purchase", async () => {
  for (const denied of [Response.json({ready:false}, {status:401}), Response.json({ready:false}, {status:403}), Response.json({})]) {
    let active = true;
    const f = fixture({status: () => active ? Response.json({ready:false}) : denied});
    const {billingScope} = await f.status();
    active = false;
    assert.equal((await f.status()).billingScope, undefined);
    assert.equal(await f.launch(billingScope), "sign-in");
    assert.equal(f.calls.length, 0);
  }
});
test("a logout during handoff prevents opening, and a second click never submits a concurrent request", async () => {
  const pending = Promise.withResolvers();
  const f = fixture({response: () => pending.promise});
  const {billingScope} = await f.status();
  const launched = f.launch(billingScope);
  assert.equal(await f.launch(billingScope, "credits"), "failed");
  f.set(null);
  pending.resolve(Response.json({code}));
  assert.equal(await launched, "sign-in");
  assert.equal(f.calls.length, 1);
  assert.equal(f.opened.length, 0);
});
test("an invalid reply, expired session or OS failure stays private and never retries", async () => {
  for (const invalid of [code.toUpperCase(), [code], code + "\n", code.slice(1), code + "#", "https://example.test"]) {
    const f = fixture({response: () => Response.json({code:invalid})});
    assert.equal(await f.launch((await f.status()).billingScope), "failed");
    assert.equal(f.opened.length, 0);
  }
  for (const status of [401, 403, 503]) {
    const f = fixture({response: () => Response.json({code}, {status})});
    assert.equal(await f.launch((await f.status()).billingScope), status === 401 ? "sign-in" : "failed");
    assert.equal(f.opened.length, 0);
    assert.equal(f.calls.length, 1);
  }
  const f = fixture({open: async url => { throw Error(url); }});
  assert.equal(await f.launch((await f.status()).billingScope), "failed");
  assert.equal(f.calls.length, 1);
});
test("only an active user gesture in the packaged local preload can request billing", async () => {
  const preload = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");
  const local = "http://127.0.0.1:23456";
  const calls = [];
  const userActivation = {isActive:false};
  let bridge;
  vm.runInNewContext(preload, {
    process: {argv:["--omb-local-origin=" + local, "--omb-company-desktop=1", "--startupbot-shared-account"]},
    location:{origin:local}, navigator:{userActivation},
    require:() => ({ contextBridge:{exposeInMainWorld:(_, api) => { bridge = api.paidPlanChat; }},
      ipcRenderer:{on(){},invoke(...args) {calls.push(args);return Promise.resolve("opened");}} }),
  });
  assert.equal(await bridge.openBilling("pro", "vi", "scope"), "failed");
  assert.equal(calls.length, 0);
  userActivation.isActive = true;
  assert.equal(await bridge.openBilling("pro", "vi", "scope"), "opened");
  assert.equal(calls[0][0], "paid-plan:billing");
  assert.deepEqual({...calls[0][1]}, {target:"pro",lang:"vi",scope:"scope"});
});

test("a pending checkout rotates the purchase scope and authorizes only that tier and invoices", async () => {
  let state = {ready:false};
  const f = fixture({status: () => Response.json(state)});
  const first = await f.status();
  for (const target of ["starter", "plus", "pro", "super", "max", "ultra"]) {
    state = {ready:false, resumePlan:target};
    const shown = await f.status();
    assert.equal(shown.resumePlan, target);
    assert.equal(shown.ready, false);
    assert.equal(shown.sessionScope, undefined);
    assert.notEqual(first.billingScope, shown.billingScope);
    assert.equal(await f.launch(first.billingScope, target), "sign-in");
    const count = f.calls.length;
    assert.equal(await f.launch(shown.billingScope, target === "starter" ? "plus" : "starter"), "failed");
    assert.equal(await f.launch(shown.billingScope, "credits"), "failed");
    assert.equal(f.calls.length, count);
    assert.equal(await f.launch(shown.billingScope, "billing"), "opened");
    assert.equal(await f.launch(shown.billingScope, target), "opened");
    assert.equal(JSON.parse(f.calls.at(-1).options.body).target, target);
  }
  for (const invalid of [{resumePlan:"bogus"}, {review:true}, {paid:true}, {retryAfter:10}, {reconciling:true}]) {
    state = {ready:false, resumePlan:"pro"};
    const {billingScope} = await f.status();
    Object.assign(state, invalid);
    await assert.rejects(f.status());
    assert.equal(await f.launch(billingScope, "pro"), "sign-in");
  }
});

test("continuing an upgrade preserves the one-time Plus entitlement and does not expose a second upgrade", async () => {
  const pass = {ready:true, plan:"plus", email:user().email, autoRenew:false, ends:Date.now()+60000,
    remaining:72, models:["openrouter/auto"], pendingUpgrade:"super"};
  const f = fixture({status:pass});
  const shown = await f.status();
  assert.equal(shown.plan, "plus");
  assert.equal(shown.resumePlan, "super");
  assert.ok(shown.sessionScope);
  assert.equal(await f.launch(shown.billingScope, "pro"), "failed");
  assert.equal(f.calls.length, 0);
  assert.equal(await f.launch(shown.billingScope, "super"), "opened");
  assert.equal(f.calls.length, 1);
  for (const patch of [{autoRenew:true}, {chatScope:"a".repeat(64)}, {pendingUpgrade:"starter"},
                       {pendingUpgrade:"plus"}, {pendingUpgrade:"wrong"}, {settling:true}]) {
    const other = await fixture({status:{...pass,...patch}}).status();
    assert.equal(other.plan, "plus");
    assert.equal(other.resumePlan, undefined);
  }
});

test("a pending change withdraws other tier handoffs without disabling the paid plan", async () => {
  for (const monthly of [true, false]) {
    const state = {ready:true, plan:"plus", email:user().email, autoRenew:monthly, ends:Date.now()+60000,
      remaining:72, models:["openrouter/auto"], ...(monthly && {chatScope:"a".repeat(64)})};
    const f = fixture({status:() => Response.json(state)});
    const initial = await f.status();
    state.allowedTiers = monthly ? ["plus"] : [];
    const held = await f.status();
    assert.equal(held.ready, true);
    assert.deepEqual(held.allowedTiers, state.allowedTiers);
    assert.notEqual(held.billingScope, initial.billingScope);
    assert.equal(await f.launch(initial.billingScope, "super"), "sign-in");
    assert.equal(await f.launch(held.billingScope, "super"), "failed");
    assert.equal(f.calls.length, 0);
    assert.equal(await f.launch(held.billingScope, "plus"), monthly ? "opened" : "failed");
    assert.equal(await f.launch(held.billingScope, "credits"), monthly ? "opened" : "failed");
    assert.equal(await f.launch(held.billingScope, "billing"), "opened");
    if (monthly) {
      for (const raw of [[], ["unknown"], ["plus", "pro"], "plus", null]) {
        state.allowedTiers = raw;
        const pending = await f.status();
        assert.deepEqual(pending.allowedTiers, []);
        assert.equal(await f.launch(pending.billingScope, "plus"), "failed");
        assert.equal(await f.launch(pending.billingScope, "credits"), "opened");
      }
      state.allowedTiers = ["starter"];
      const recovery = await f.status();
      assert.equal(await f.launch(recovery.billingScope, "plus"), "failed");
      assert.equal(await f.launch(recovery.billingScope, "starter"), "opened");
    }
    delete state.allowedTiers;
    assert.equal(await f.launch((await f.status()).billingScope,"super"), "opened");
  }
});

test("only a verified monthly payment target and invoices remain available while settling",async()=>{
  const pending={...monthly(),settling:true,reconciling:true,receiptReview:false,allowedTiers:["pro"],resumeUpgrade:"pro"};
  for (const change of [{},{allowedTiers:[]},{receiptReview:true},{resumeUpgrade:"starter"},{review:true}]) {
    const f=fixture({status:{...pending,...change}});
    const shown=await f.status();
    const valid=Object.keys(change).length===0;
    assert.equal(shown.settling,true);
    assert.equal(shown.resumePlan,valid?"pro":undefined);
    for (const target of ["starter","plus","super","credits","pro","billing"]) {
      const ok=target==="billing" || (target==="pro" && valid);
      assert.equal(await f.launch(shown.billingScope,target),ok?"opened":"failed");
    }
  }
});

test("stale monthly Continue checks the payment again before launching the browser",async()=>{
  const state={...monthly(),settling:true,reconciling:true,receiptReview:false,allowedTiers:["pro"],resumeUpgrade:"pro"};
  const f=fixture({status:()=>Response.json(state)});
  const {billingScope}=await f.status();
  delete state.resumeUpgrade;
  state.allowedTiers=[];
  assert.equal(await f.launch(billingScope,"pro"),"failed");
  assert.equal(f.calls.length,0);
  assert.equal(f.opened.length,0);
});
