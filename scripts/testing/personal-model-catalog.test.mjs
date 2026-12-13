import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { personalModelRows } from "../../apps/ai-pilot/personal-model-catalog.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const account = "owner";
const row = (id, prompt = "0.000008", completion = "0.00004") => ({
  id, pricing:{prompt,completion},architecture:{input_modalities:["text"],output_modalities:["text"]},
  top_provider:{max_completion_tokens:512},
});
const last = "openai/gpt-6.3-astra";
let f, cookie;
const post = (path,body = {}) => f.call(path,cookie,{account,...body});
const list = () => f.call("/provider/models",cookie);
const send = (choice,extra = {}) => post("/send", {provider:"openrouter",thread:randomUUID(),id:randomUUID(),
  prompt:"Write an outline",save:true,model:choice.model,modelQuote:choice.quote,...extra});

async function connect() {
  const start = await (await post("/provider/start")).json();
  const state = new URL(start.url).searchParams.get("state");
  expect((await post("/provider/complete",{state,code:"fixture-code"})).status).toBe(200);
}
beforeEach(async () => {
  f = await startMobileFixture();
  cookie = await f.login(account);
  f.settings.openRouterOAuth = true;
  await connect();
});
afterEach(async () => f.close());

it("lists the account catalog separately and charges only the selected personal route",async () => {
  const data = Array.from({length:512},(_,n)=>row("vendor/option-"+n));
  data.push(row("vendor/test:free","0","0"),row("openrouter/auto","-1","-1"),row(last));
  let seen;
  f.behavior.catalog = init => { seen = init; return Response.json({data}); };
  const response = await list();
  expect(response.headers.get("cache-control")).toBe("no-store");
  const catalog = await response.json();
  expect(catalog.models.map(r=>r.model)).toEqual(data.map(r=>r.id));
  expect(seen.redirect).toBe("error");
  expect(seen.headers.authorization).toBe("Bearer " + f.behavior.personalKey);
  expect(JSON.stringify(catalog)).not.toContain(f.behavior.personalKey);
  expect(catalog.models.at(-2)).toEqual({model:"openrouter/auto",unavailable:true});
  const [wallet,personal] = (await (await f.call("/providers/v2",cookie)).json()).engines[0].routes;
  expect(wallet.models.map(r=>r.model)).toEqual([f.config.model]);
  expect(personal.models).toHaveLength(514);
  expect(personal.models.at(-2).maxOutputUsdPerMillion).toBe(0);
  expect(f.generations).toHaveLength(0);
  const choice = catalog.models.at(-1);
  expect((await send(choice,{provider:"managed"})).status).toBe(409);
  expect((await send(choice,{model:"vendor/option-1"})).status).toBe(409);
  const thread = randomUUID();
  expect(await (await send(choice,{thread})).text()).toContain('"state":"complete"');
  expect((await post("/provider/use-wallet",{thread})).status).toBe(409);
  const saved = (await (await f.call("/threads",cookie)).json()).threads[0];
  expect(saved).toMatchObject({provider:"openrouter",model:last});
  expect(f.generations).toHaveLength(1);
  expect(f.generations[0]).toMatchObject({model:last,max_tokens:512,provider:{max_price:{prompt:8,completion:40,request:0}}});
  expect(f.behavior.chatKeys).toEqual(["Bearer "+f.behavior.personalKey]);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
  expect(f.ledger.db.prepare("SELECT model FROM mobile_byok_usage").get().model).toBe(last);
});

it("does not reuse another session's choice or reveal a disconnected catalog",async () => {
  const first = (await (await list()).json()).models[0];
  cookie = await f.login(account);
  expect((await list()).status).toBe(409);
  await connect();
  expect((await send(first)).status).toBe(409);
  await post("/provider/disconnect");
  await connect();
  expect((await send(first)).status).toBe(409);
  expect(f.generations).toHaveLength(0);
});

it("discards a result arriving after disconnection and never substitutes wallet models",async () => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.behavior.catalog = async () => { started.resolve(); await release.promise; return Response.json({data:[row(last)]}); };
  const reading = list();
  await started.promise;
  await post("/provider/disconnect");
  release.resolve();
  expect((await reading).status).toBe(409);
  await connect();
  f.behavior.catalog = () => new Response("",{status:503});
  expect((await list()).status).toBe(503);
  expect(f.behavior.keyCalls).toBe(0);
});

it("never prices unsupported, duplicate or malformed entries as ordinary text",()=>{
  const data = [row("duplicate"),row("duplicate"),row("price",""),row("negative","-1"),row("vendor/test:batch"),row("fake","0xFF"),
    {...row("speech"),architecture:{output_modalities:["audio"]}},
    {...row("request"),pricing:{prompt:"0",completion:"0",request:"0.01"}}];
  expect(personalModelRows(data,500).every(r => r.unavailable)).toBe(true);
});

it("rechecks prices after the cache expires and refuses a stale quote",async()=>{
  let reads = 0;
  f.behavior.catalog = () => Response.json({data:[row(last,++reads === 1 ? "0.000008" : "0.000009")]});
  const [a,b] = await Promise.all([list(),list()]);
  const old = (await a.json()).models[0];
  expect((await b.json()).models[0]).toEqual(old);
  expect(reads).toBe(1);
  const realNow = Date.now;
  const later = realNow()+61000;
  try {
    Date.now = () => later;
    expect((await send(old)).status).toBe(409);
    expect(reads).toBe(2);
    expect(f.generations).toHaveLength(0);
  } finally { Date.now = realNow; }
});
