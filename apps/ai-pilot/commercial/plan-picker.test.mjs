import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { commercialPlans } from "./catalog.mjs";
import { changeOption, displayPlans, planChoices, planPicker, purchaseState } from "./plan-picker.js";

const plans = commercialPlans.map(p => ({ ...p, available: true, models: ["openai/model"], concurrency: 1 }));
const urls = { sandbox: "https://test.checkout.dodopayments.com/session/cks_sandbox", live: "https://checkout.dodopayments.com/session/cks_live" };

function setup(t, overrides, handlers = {}) {
  const win = new Window();
  t.after(() => win.close());
  const doc = win.document;
  const node = (parent, tag, text) => {
    const child = doc.createElement(tag);
    child.textContent = text;
    parent.append(child);
    return child;
  };
  const modal = node(doc.body, "dialog", "");
  const hub = node(doc.body, "main", "");
  const a = {
    email: "test@example.org", environment: "sandbox", billingProvider: "dodo", plans,
    checkoutGeneration: "generation", revision: 7, state: "none", ...overrides,
  };
  const actions = [], navigated = [], notices = [];
  let current = true, refreshes = 0;
  const picker = planPicker({
    node, modal, t: (_vi, en) => en, price: amount => "$" + amount / 100, invalid: "blocked",
    checkout: async (...args) => { actions.push(args); return { url: urls[a.environment] }; },
    api: assert.fail, notify: msg => notices.push(msg), navigate: url => navigated.push(url),
    refresh: async () => { refreshes++; }, ...handlers,
  });
  picker.show(hub, a, () => current, overrides?.returned);
  const buttons = () => Array.from(hub.querySelectorAll("button"));
  const select = (label) => {
    const b = buttons().find(b => b.textContent === label);
    assert.ok(b && !b.disabled, label);
    b.click();
    assert.ok(modal.open);
  };
  return { hub, a, modal, picker, buttons, select, actions, notices, navigated, refreshes: () => refreshes,
    go: () => modal.querySelector("button:last-child"), invalidate: () => { current = false; } };
}

test("presentation order keeps the monthly contracts and Starter denominator intact", () => {
  const cards = displayPlans(planChoices(plans));
  assert.deepEqual(cards.map(p => [p.id,p.amount,p.relative]), [
    ["super",10000,10], ["max",20000,20], ["ultra",50000,50],
    ["starter",1000,1], ["plus",2000,2], ["pro",5000,5],
  ]);
  assert.equal(plans[0].id, "starter");
  for (const p of cards) for (const key of ["allowance", "models", "aiBps", "price", "windows"]) assert.ok(!(key in p));
  const routes = Array.from({ length: 29 }, (_, i) => "provider/route-" + i);
  assert.equal(planChoices([{ ...plans[0], models: routes }])[0].modelCount, 29);
});

test("each choice shows the correct account, tax terms and monthly price and can go back", async t => {
  const f = setup(t);
  for (const p of plans) {
    f.select("Choose " + p.name.slice(11));
    assert.ok(f.modal.textContent.includes(p.name));
    assert.ok(f.modal.textContent.includes("$" + p.amount / 100 + " / month"));
    assert.ok(f.modal.textContent.includes(f.a.email));
    assert.match(f.modal.textContent, /before tax/);
    f.modal.querySelector("button").click();
    assert.ok(!f.modal.open);
  }
  assert.deepEqual(f.actions, []);
  f.select("Choose Max");
  const go = f.go();
  await Promise.all([go.onclick(),go.onclick()]);
  assert.deepEqual(f.actions, [["checkout",{ plan:"max",revision:7,checkoutGeneration:"generation" }]]);
  assert.deepEqual(f.navigated,[urls.sandbox]);
});

test("live terms attach only to the active buyer and chosen revision", async t => {
  const ack = Promise.withResolvers();
  const terms = [];
  const f = setup(t, { environment:"live", modelTerms:{ revision:"v3",accepted:false } },
    { api(...args){terms.push(args);return ack.promise;} });
  f.select("Choose Plus");
  assert.equal(f.go().disabled,true);
  await f.go().onclick();
  assert.deepEqual(terms,[]);
  const agree = f.modal.querySelector('input[type="checkbox"]');
  agree.click();
  const pending = f.go().onclick();
  await f.go().onclick();
  assert.deepEqual(terms,[["model-terms",{revision:"v3",language:"en",agree:true}]]);
  f.invalidate();
  ack.resolve({accepted:true,revision:"v3"});
  await pending;
  assert.deepEqual(f.actions,[]);
  assert.deepEqual(f.navigated,[]);
});

test("checkout errors, cross-environment URLs and delayed redirects never navigate a new session", async t => {
  const later = Promise.withResolvers();
  const replies = [async () => {throw Error("retry");},async () => ({url:urls.live}),() => later.promise];
  const f = setup(t, {}, {checkout: () => replies.shift()()});
  f.select("Choose Ultra");
  for (const message of ["retry","blocked"]) {
    await f.go().onclick();
    assert.equal(f.modal.querySelector('[role="alert"]').textContent,message);
    assert.equal(f.go().disabled,false);
  }
  const pending = f.go().onclick();
  f.picker.close();
  later.resolve({url:urls.sandbox});
  await pending;
  assert.deepEqual(f.navigated,[]);
});

const active = { state:"active",period:{plan:"pro"},subscribed:true,renew:true,nextAt:Date.now()+86400000,subscriptionView:"s1" };
test("both directions change the subscription without opening another checkout", async t => {
  for (const p of plans.filter(p=>p.id!=="pro")) {
    const f = setup(t, active);
    const kind = p.amount>5000 ? "upgrade" : "downgrade";
    assert.equal(changeOption(f.a,p),kind);
    assert.equal(f.hub.querySelectorAll("button.upgrade").length,3);
    assert.equal(f.hub.querySelectorAll("button.downgrade").length,2);
    f.select((kind==="upgrade"?"Upgrade to ":"Downgrade to ")+p.name.slice(11));
    assert.match(f.modal.textContent,/Nothing due today/);
    await f.go().onclick();
    assert.deepEqual(f.actions,[["manage",{action:"change",plan:p.id,amount:p.amount,revision:7,subscriptionView:"s1"}]]);
    assert.equal(f.refreshes(),1);
    assert.deepEqual(f.navigated,[]);
  }
});
test("keep current plan removes a scheduled switch without another purchase", async t => {
  const f = setup(t,{...active,nextPlan:"max"});
  assert.deepEqual(f.buttons().map(b=>b.textContent),["Refresh","Keep Pro"]);
  f.select("Keep Pro");
  await f.go().onclick();
  assert.deepEqual(f.actions,[["manage",{action:"keep",plan:"pro",amount:5000,revision:7,subscriptionView:"s1"}]]);
});
test("held, prepaid, closed, unknown returns and pending accounts cannot order", async t => {
  for(const flags of [{...active,period:{plan:"pro",frozen:true}}, {payos:{prepaid:true}}, {admin:true},
    {accepting:false},{returned:true},{paddlePending:{plan:"starter"}},{...active,renew:false}]) {
    const f=setup(t,flags);
    assert.deepEqual(f.buttons().map(b=>b.textContent),["Refresh"]);
    await f.buttons()[0].onclick();
    assert.deepEqual(f.notices,[""]);
    assert.equal(f.refreshes(),1);
  }
});
test("resume binds the original plan and pending order", async t => {
  const f = setup(t,{paddlePending:{plan:"plus",canResume:true},checkoutView:"order"});
  assert.equal(purchaseState(f.a),"pending");
  f.picker.review(f.a,plans[0],()=>true,true);
  assert.equal(f.modal.open,false);
  f.picker.review(f.a,plans[1],()=>true,true);
  await f.go().onclick();
  assert.equal(f.actions[0][1].checkoutView,"order");
  assert.equal(f.actions[0][1].plan,"plus");
});

test("a pending switch blocks another change, a pending cancellation permits only Keep", async t => {
  const pending = setup(t, { ...active, planChangePending: true });
  assert.deepEqual(pending.buttons().map(b => b.textContent), ["Refresh"]);
  const retry = setup(t, { ...active, planChangePending: true, nextPlan: "ultra" });
  assert.deepEqual(retry.buttons().map(b => b.textContent), ["Refresh", "Keep Pro"]);
  retry.select("Keep Pro");
  await retry.go().onclick();
  assert.equal(retry.actions[0][1].action, "keep");
});
