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
    go: () => modal.querySelector(".review-controls button:last-child"), invalidate: () => { current = false; } };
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
    const total = p.amount - 2500 + 1750;
    const f = setup(t, active, { api: async (path, data) => {
      assert.equal(path, "upgrade-quote");
      assert.deepEqual(data, { plan:p.id,amount:p.amount,revision:7,subscriptionView:"s1" });
      return { request:"q1", list:p.amount, credit:2500, amount:p.amount-2500, total, tax:1750,
        elapsedBps:2666, usageBps:5000, nextAt:Date.now()+30*86400000, expiresAt:Date.now()+120000 };
    } });
    const kind = p.amount>5000 ? "upgrade" : "downgrade";
    assert.equal(changeOption(f.a,p),kind);
    assert.equal(f.hub.querySelectorAll("button.upgrade").length,3);
    assert.equal(f.hub.querySelectorAll("button.downgrade").length,2);
    f.select((kind==="upgrade"?"Upgrade to ":"Downgrade to ")+p.name.slice(11));
    const upgrade = kind === "upgrade";
    if (upgrade) {
      assert.equal(f.go().disabled,true);
      await Promise.resolve();
      assert.match(f.modal.textContent,/Due today/);
      assert.match(f.modal.textContent,/50%/);
      assert.equal(f.go().textContent,"Pay $" + total/100);
    } else assert.match(f.modal.textContent,/Nothing due today/);
    assert.doesNotMatch(f.modal.textContent + f.hub.textContent,/refund/i);
    await Promise.all([f.go().onclick(), f.go().onclick()]);
    assert.deepEqual(f.actions,[["manage",{action:upgrade?"upgrade":"change",plan:p.id,amount:p.amount,
      revision:7,subscriptionView:"s1",...(upgrade ? {quote:"q1",total} : {})}]]);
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
    {accepting:false},{returned:true},{paddlePending:{plan:"starter"}},{...active,renew:false},{...active,upgradePending:true},{...active,cancellationPending:true}]) {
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

test("a late, mismatched, missing or expired price never enables the charge", async t => {
  for (const invalid of [{ total:20000 }, { credit:-1 }, { expiresAt:0 }, { request:null }]) {
    const f = setup(t,active,{api:async()=>({
      request:"quote",list:20000,amount:17500,credit:2500,total:19250,tax:1750,
      usageBps:5000,elapsedBps:2666,nextAt:Date.now()+30*86400000,expiresAt:Date.now()+120000,...invalid,
    })});
    f.select("Upgrade to Max");
    await Promise.resolve();
    assert.equal(f.go().disabled,true);
    await f.go().onclick();
    assert.deepEqual(f.actions,[]);
    assert.equal(f.modal.querySelector('[role="alert"]').textContent,"blocked");
  }
  const later=Promise.withResolvers();
  const f=setup(t,active,{api:()=>later.promise});
  f.select("Upgrade to Max");
  f.modal.querySelector("button").click();
  f.select("Downgrade to Plus");
  later.reject(Error("stale"));
  await Promise.resolve();
  assert.doesNotMatch(f.modal.textContent,/stale/);
  assert.match(f.modal.textContent,/Nothing due today/);
});

test("a changed quote refreshes the bill and waits for another click before charging", async t => {
  let attempts=0,quotes=0;
  const f=setup(t,active,{
    api:async()=>({request:"q"+(++quotes),list:20000,credit:quotes===1?2500:2000,amount:quotes===1?17500:18000,
      tax:0,total:quotes===1?17500:18000,elapsedBps:2666,usageBps:quotes===1?5000:6000,
      nextAt:Date.now()+30*86400000,expiresAt:Date.now()+120000}),
    checkout:async(path,data)=>{
      assert.equal(path,"manage");
      attempts++;
      if(attempts===1)throw Object.assign(Error("review latest amount"),{code:"upgrade_quote_changed"});
      assert.deepEqual([data.total,data.quote],[18000,"q2"]);
    },
  });
  f.select("Upgrade to Max");
  await Promise.resolve();
  assert.equal(f.go().textContent,"Pay $175");
  await f.go().onclick();
  assert.equal(f.go().textContent,"Pay $180");
  assert.equal(attempts,1);
  assert.ok(f.modal.open);
  await f.go().onclick();
  assert.equal(attempts,2);
  assert.equal(f.refreshes(),1);
});

const marketing = { checkout: true, upgrade: true };
function promotion(f) {
  const input = f.modal.querySelector('input[name="promo"]');
  assert.ok(input);
  const [apply, remove] = f.modal.querySelectorAll(".promo-field button");
  return { input, apply, remove, enter(value) { input.value = value; return input.oninput(); } };
}
const offer = (promoCode = "SAVE_5") => ({
  list: 5000, promoAmount: 500, amount: 4500, promoCode, allowancePercent: 90,
});
const upgradeOffer = (promo, request) => ({
  request, list: 20000, amount: promo ? 16500 : 17500, credit: 2500, tax: 1000, total: promo ? 17500 : 18500,
  usageBps: 5000, elapsedBps: 3600, nextAt: Date.now() + 30 * 86400000, expiresAt: Date.now() + 120000,
  ...(promo ? { promoCode: promo, promoAmount: 1000, allowancePercent: 95 } : {}),
});

test("codes are gated separately and excluded from resume, keep and downgrade", async t => {
  for (const [flags, label] of [
    [{ marketing: { upgrade: true } }, "Choose Pro"],
    [{ ...active, marketing: { checkout: true } }, "Upgrade to Max"],
    [{ ...active, marketing }, "Downgrade to Plus"],
    [{ ...active, marketing, nextPlan: "max" }, "Keep Pro"],
  ]) {
    const f = setup(t, flags, { api: async () => upgradeOffer(null, "base") });
    f.select(label);
    assert.equal(f.modal.querySelector(".promo-field"), null);
  }
  const f = setup(t, { marketing, paddlePending: { plan: "plus", canResume: true }, checkoutView: "order" });
  f.picker.review(f.a, plans[1], () => true, true);
  assert.ok(f.modal.open);
  assert.equal(f.modal.querySelector(".promo-field"), null);
});

test("checkout explicitly applies the normalized campaign and displays the first-period allowance before consent", async t => {
  const calls = [];
  const f = setup(t, { marketing, modelTerms: { revision: "v3", accepted: false } }, {
    api: async (path, body) => {
      calls.push([path, body]);
      return path === "promotion-quote" ? offer() : { accepted: true, revision: "v3" };
    },
  });
  f.select("Choose Pro");
  const { enter, apply, remove } = promotion(f);
  assert.equal(remove.hidden, true);
  enter("  save_5  ");
  await f.go().onclick();
  assert.deepEqual(calls, []);
  await apply.onclick();
  assert.deepEqual(calls, [["promotion-quote", {
    plan: "pro", amount: 5000, revision: 7, checkoutGeneration: "generation", promo: "SAVE_5",
  }]]);
  assert.match(f.modal.textContent, /First month\$50Promo SAVE_5−\$5Before tax\$45 USD.*90%.*Renews at \$50/);
  assert.equal(f.go().disabled, true);
  f.modal.querySelector('input[type="checkbox"]').click();
  const action = f.go();
  await Promise.all([action.onclick(), action.onclick()]);
  assert.equal(calls[1][0], "model-terms");
  assert.deepEqual(f.actions, [["checkout", {
    plan: "pro", revision: 7, checkoutGeneration: "generation", promo: "SAVE_5", promoAmount: 500, allowancePercent: 90,
  }]]);
  assert.deepEqual(f.navigated, [urls.sandbox]);
});

test("replacing a code supersedes a delayed quote and clearing ignores all previous discounts", async t => {
  const slow = Promise.withResolvers();
  const f = setup(t, { marketing }, { api: (_, data) => data.promo === "OLD" ? slow.promise : Promise.resolve(offer(data.promo)) });
  f.select("Choose Pro");
  const { enter, apply, remove } = promotion(f);
  enter("old");
  const prior = apply.onclick();
  assert.equal(f.go().disabled, true);
  enter("new-code");
  await apply.onclick();
  slow.resolve(offer("OLD"));
  await prior;
  assert.doesNotMatch(f.modal.textContent, /Promo OLD/);
  assert.match(f.modal.textContent, /Promo NEW-CODE/);
  enter("edited");
  assert.equal(f.go().disabled, true);
  await f.go().onclick();
  assert.deepEqual(f.actions, []);
  await remove.onclick();
  assert.doesNotMatch(f.modal.textContent, /\$45|90%/);
  await f.go().onclick();
  assert.deepEqual(f.actions, [["checkout", { plan: "pro", revision: 7, checkoutGeneration: "generation" }]]);
});

test("bad, expired or mismatched codes cannot silently charge list price", async t => {
  const unavailable = () => { throw Object.assign(Error("promo"), { code: "promo_unavailable" }); };
  for (const answer of [unavailable, () => offer("NOT_MINE"), () => ({ ...offer(), amount: 10 }),
    () => ({ ...offer(), promoAmount: -500 }), () => ({ ...offer(), allowancePercent: 101 }),
    () => ({ ...offer(), allowancePercent: 95 }), () => ({ ...offer(), allowancePercent: undefined }),
    () => ({ ...offer(), allowancePercent: "90" })]) {
    const f = setup(t, { marketing }, { api: answer });
    f.select("Choose Pro");
    const { enter, apply, remove } = promotion(f);
    for (const code of ["!", "X".repeat(33), "SAVE_5"]) {
      enter(code);
      await apply.onclick();
      assert.equal(f.go().disabled, true);
      assert.match(f.modal.textContent, /invalid or expired/);
      await f.go().onclick();
    }
    assert.deepEqual(f.actions, []);
    await remove.onclick();
    assert.equal(f.go().disabled, false);
  }
});

test("promo rejection at checkout lets the buyer remove it before a separate full-price confirmation", async t => {
  const attempts = [];
  const f = setup(t, { marketing }, {
    api: async () => offer(),
    checkout: async (_, body) => {
      attempts.push(body);
      if (body.promo) throw Object.assign(Error("expired"), { code: "promo_unavailable" });
      return { url: urls.sandbox };
    },
  });
  f.select("Choose Pro");
  const { enter, apply, remove } = promotion(f);
  enter("save_5");
  await apply.onclick();
  await f.go().onclick();
  assert.equal(f.go().disabled, true);
  assert.equal(remove.disabled, false);
  assert.deepEqual(f.navigated, []);
  await remove.onclick();
  assert.equal(attempts.length, 1);
  await f.go().onclick();
  assert.deepEqual(attempts[1], { plan: "pro", revision: 7, checkoutGeneration: "generation" });
  assert.deepEqual(f.navigated, [urls.sandbox]);
});

test("upgrade requests serialize and removal obtains a new full-price quote before charging", async t => {
  const base = Promise.withResolvers();
  const requests = [];
  const f = setup(t, { ...active, marketing }, { api: async (path, data) => {
    requests.push([path, data]);
    if (requests.length === 1) return base.promise;
    return upgradeOffer(data.promo, "quote-" + requests.length);
  } });
  f.select("Upgrade to Max");
  const { enter, apply, remove } = promotion(f);
  enter("flash-5");
  const applied = apply.onclick();
  assert.equal(requests.length, 1);
  base.resolve(upgradeOffer(null, "base"));
  await applied;
  assert.deepEqual(requests[1], ["upgrade-quote", {
    plan: "max", amount: 20000, subscriptionView: "s1", revision: 7, promo: "FLASH-5",
  }]);
  assert.equal(f.go().textContent, "Pay $175");
  assert.match(f.modal.textContent, /Unused value of Pro−\$25Promo FLASH-5−\$10Subtotal\$165.*95%/);
  const removed = remove.onclick();
  assert.equal(f.go().disabled, true);
  await removed;
  assert.equal(requests[2][1].promo, undefined);
  assert.equal(f.go().textContent, "Pay $185");
  assert.deepEqual(f.actions, []);
  await f.go().onclick();
  assert.deepEqual(f.actions, [["manage", { action: "upgrade", plan: "max", amount: 20000,
    subscriptionView: "s1", revision: 7, quote: "quote-3", total: 18500 }]]);
});

test("a stale upgrade retains the same promotion but requires approval of a new quote", async t => {
  const codes = [], attempts = [];
  const f = setup(t, { ...active, marketing }, {
    api: async (_, body) => { codes.push(body.promo); return upgradeOffer(body.promo, "q" + codes.length); },
    checkout: async (_, body) => {
      attempts.push(body);
      if (attempts.length === 1) throw Object.assign(Error("review again"), { code: "upgrade_quote_changed" });
    },
  });
  f.select("Upgrade to Max");
  await Promise.resolve();
  const { enter, apply } = promotion(f);
  enter("sale");
  await apply.onclick();
  await f.go().onclick();
  assert.deepEqual(codes, [undefined, "SALE", "SALE"]);
  assert.equal(attempts.length, 1);
  await f.go().onclick();
  assert.deepEqual(attempts[1], { action: "upgrade", plan: "max", amount: 20000,
    subscriptionView: "s1", revision: 7, quote: "q3", total: 17500 });
});

test("checkout pins the exact first-cycle allowance, funded or truncated to two decimal places", async t => {
  for (const allowancePercent of [100, 94.99]) {
    const f = setup(t, { marketing, plans: plans.map(p => p.id === "pro" ? { ...p, amount: 4999 } : p) }, {
      api: async () => ({ list: 4999, promoCode: "SAVE", promoAmount: 250, amount: 4749, allowancePercent }),
    });
    f.select("Choose Pro");
    const { enter, apply } = promotion(f);
    enter("save");
    await apply.onclick();
    assert.equal(f.go().disabled, false);
    assert.equal(f.modal.textContent.includes("94.99%"), allowancePercent === 94.99);
    await f.go().onclick();
    assert.deepEqual(f.actions, [["checkout", { plan: "pro", revision: 7, checkoutGeneration: "generation",
      promo: "SAVE", promoAmount: 250, allowancePercent }]]);
  }
});

test("a 10% campaign on the $150 upgrade balance deducts $15 and shows $135 before tax", async t => {
  const f = setup(t, { ...active, period: { plan: "super" }, marketing }, {
    api: async (_, { promo }) => {
      const q = { ...upgradeOffer(null, "regular"), credit: 5000, amount: 15000, tax: 1500, total: 16500 };
      return promo ? { ...q, request: "discounted", promoCode: promo, promoAmount: 1500,
        amount: 13500, tax: 1350, total: 14850, allowancePercent: 92.5 } : q;
    },
  });
  f.select("Upgrade to Max");
  await Promise.resolve();
  const { enter, apply } = promotion(f);
  enter("TEN");
  await apply.onclick();
  assert.match(f.modal.textContent, /New month\$200Unused value of Super−\$50Promo TEN−\$15Subtotal\$135Applicable tax\$13.5Due today\$148.5 USD/);
  assert.match(f.modal.textContent, /92.5%/);
  assert.deepEqual(f.actions, []);
  await f.go().onclick();
  assert.deepEqual(f.actions, [["manage", { action: "upgrade", plan: "max", amount: 20000,
    subscriptionView: "s1", revision: 7, quote: "discounted", total: 14850 }]]);
});

test("the labeled close control only dismisses its own idle review", async t => {
  const payment = Promise.withResolvers();
  const f = setup(t, {}, { checkout: () => payment.promise });
  f.select("Choose Plus");
  const close = f.modal.querySelector(".review-close");
  assert.equal(close.getAttribute("aria-label"), "Close");
  close.click();
  f.select("Choose Pro");
  close.onclick();
  assert.ok(f.modal.open);
  const current = f.modal.querySelector(".review-close");
  const pending = f.go().onclick();
  assert.equal(current.disabled, true);
  current.onclick();
  assert.ok(f.modal.open);
  payment.reject(new Error("try again"));
  await pending;
  assert.equal(current.disabled, false);
  current.click();
  assert.ok(!f.modal.open);
});

test("mobile changes visual and keyboard order without losing the order under review", async t => {
  const {hub,modal,select,go,actions} = setup(t);
  const win = hub.ownerDocument.defaultView;
  const prices = () => Array.from(hub.querySelectorAll(".plan-grid [data-cents]"), p => Number(p.dataset.cents));
  const mobile = [1000,2000,5000,10000,20000,50000];
  const desktop = [10000,20000,50000,1000,2000,5000];
  const detailPrices = () => Array.from(hub.querySelectorAll("[data-plan-details] [data-cents]"), p => Number(p.dataset.cents));
  assert.deepEqual(prices(),desktop);
  assert.deepEqual(detailPrices(),desktop);
  hub.querySelector("details").open = true;
  win.happyDOM.setWindowSize({width:390,height:844});
  assert.deepEqual(prices(),mobile);
  assert.deepEqual(detailPrices(),mobile);
  select("Choose Plus");
  win.happyDOM.setWindowSize({width:1280,height:720});
  assert.deepEqual(prices(),desktop);
  assert.deepEqual(detailPrices(),desktop);
  assert.equal(modal.open,true);
  go().click();
  await new Promise(resolve => setTimeout(resolve,0));
  assert.equal(actions.length,1);
  assert.match(JSON.stringify(actions[0]),/plus/);
});
