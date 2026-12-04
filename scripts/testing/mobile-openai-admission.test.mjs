import {expect,it,vi} from "vitest";
import {Ledger,digest} from "../../apps/ai-pilot/ledger.mjs";
import {mobileOpenRouter} from "../../apps/ai-pilot/mobile-openrouter.mjs";
import {dispatchOpenAI,quoteOpenAI} from "../../apps/ai-pilot/mobile-openai-admission.mjs";

const key="synthetic-test-value";
const policy={enabled:true,revision:"one",provider:"openai-direct",model:"fixture",tier:"default",currency:"USD",
  maxInput:"100000",maxOutput:"32",usdPerMillion:{input:"1",cached:"0.5",output:"2"}};
const current={owner:"alice",thread:"one",id:"send",provider:policy.provider,payer:"personal",model:policy.model,
  sessionProof:digest("fixture"),keyHash:digest(key)};
const messages=[{role:"user",content:"private fixture"}];
const fingerprint=quoteOpenAI(policy,current,messages).fingerprint;
function fixture(t) {
  const ledger=new Ledger(":memory:");
  t.onTestFinished(()=>ledger.db.close());
  mobileOpenRouter(ledger,{},()=>{throw Error("unexpected network")});
  const frame=fields=>"data: "+JSON.stringify({object:"chat.completion.chunk",id:"fixture-id",model:policy.model,...fields})+"\n\n";
  const http=vi.fn(async()=>new Response(
    frame({choices:[{index:0,delta:{content:"answer"},finish_reason:"stop"}]})+
    frame({choices:[],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}})+"data: [DONE]\n\n",
    {headers:{"content-type":"text/event-stream"}}));
  const send=options=>dispatchOpenAI({ledger,policy,current,messages,fingerprint,key,project:"proj_fixture",http,admit:()=>true,
    signal:new AbortController().signal,onDelta:()=>{},...options});
  return {send,http,db:ledger.db,rows:()=>ledger.db.prepare("SELECT * FROM mobile_byok_usage").all()};
}

it("admits once before dispatch and keeps token evidence separate from invoice settlement",async t=>{
  const {send,http,rows}=fixture(t);
  const first=send();
  await expect(send()).rejects.toThrow("request_exists");
  expect(await first).toMatchObject({billing:"unverified"});
  expect(http).toHaveBeenCalledTimes(1);
  expect(rows()).toMatchObject([{provider:"openai-direct",reserved:100064,cost:null,generation:"fixture-id"}]);
  expect(JSON.parse(rows()[0].streamEvidence).usage.input).toBe(2);
  expect(JSON.stringify(rows())).not.toContain(key);
  expect(JSON.stringify(rows())).not.toContain(messages[0].content);
});

it("rolls back denied admission and rejects changed consent before network",async t=>{
  const {send,http,rows}=fixture(t);
  for(const change of [{admit:()=>false},{key:"other"},{messages:[{role:"user",content:"other"}]},
      {policy:{...policy,revision:"two"}},{current:{...current,sessionProof:digest("replacement")}}])
    await expect(send(change)).rejects.toThrow();
  expect(rows()).toEqual([]);
  expect(http).not.toHaveBeenCalled();
});

it("keeps uncertain exposure across UTC and refuses another admission beyond quota",async t=>{
  const {send,http,rows,db}=fixture(t);
  http.mockResolvedValueOnce(new Response("",{status:429}));
  await expect(send()).rejects.toThrow("openai_direct_outcome_unknown");
  db.prepare("UPDATE mobile_byok_usage SET created=0,reserved=200000").run();
  const next={...current,id:"next"};
  await expect(send({current:next,fingerprint:quoteOpenAI(policy,next,messages).fingerprint})).rejects.toThrow("provider_daily_limit");
  expect(rows()).toMatchObject([{cost:null}]);
  expect(http).toHaveBeenCalledTimes(1);
});

it("fences legacy mixed-case UUIDs in both payer directions without folding opaque IDs",t=>{
  const ledger=new Ledger(":memory:");
  t.onTestFinished(()=>ledger.db.close());
  mobileOpenRouter(ledger,{},()=>{throw Error("unexpected network")});
  ledger.issue("alice");
  const mixed="a1234567-ABcd-4123-8123-123456789abc";
  const insert=ledger.db.prepare("INSERT INTO requests(owner,id,fingerprint,state,created) VALUES ('alice',?,'fixture','held',0)");
  insert.run(mixed);
  expect(()=>ledger.assertRequestPayer("alice",mixed.toLowerCase(),"openai-direct")).toThrow("request_conflict");
  expect(()=>ledger.assertRequestPayer("alice",mixed.toUpperCase(),"managed")).toThrow("request_conflict");
  expect(()=>ledger.assertRequestPayer("bob",mixed.toLowerCase(),"openai-direct")).not.toThrow();
  insert.run("Opaque-Id");
  expect(()=>ledger.assertRequestPayer("alice","opaque-id","openai-direct")).not.toThrow();
  expect(()=>ledger.assertRequestPayer("alice","Opaque-Id","openai-direct")).toThrow("request_conflict");
});
