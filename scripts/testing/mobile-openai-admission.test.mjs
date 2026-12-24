import {expect,it,vi} from "vitest";
import {Ledger,digest} from "../../apps/ai-pilot/ledger.mjs";
import {mobileOpenRouter} from "../../apps/ai-pilot/mobile-openrouter.mjs";
import {dispatchOpenAI,quoteOpenAI} from "../../apps/ai-pilot/mobile-openai-admission.mjs";

const overrides=vi.hoisted(()=>({}));
vi.mock("../../apps/ai-pilot/mobile-openai-specs.mjs",()=>({
  reviewedOpenAISpec:()=>({project:"proj_fixture",tariff:"fixture-standard",model:"fixture",revision:"one",tier:"default",currency:"USD",
    validFrom:0,expiresAt:4102444800000,contextTokens:100000,maxOutput:32,
    usdPerMillion:{input:"1",cached:"0.5",output:"2"},...overrides}),
}));

const key="synthetic-test-value";
const policy={enabled:true,revision:"one",provider:"openai-direct",model:"fixture",tier:"default",currency:"USD",
  maxInput:"100000",maxOutput:"32",usdPerMillion:{input:"1",cached:"0.5",output:"2"}};
const current={owner:"alice",thread:"one",id:"send",provider:policy.provider,payer:"personal",model:policy.model,
  sessionProof:digest("fixture"),keyHash:digest(key)};
const messages=[{role:"user",content:"private fixture"}];
const fingerprint=quoteOpenAI(policy,current,messages,"proj_fixture").fingerprint;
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
  await expect(send({current:next,fingerprint:quoteOpenAI(policy,next,messages,"proj_fixture").fingerprint})).rejects.toThrow("provider_daily_limit");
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

it("rechecks expiry in the admission transaction and rolls back before HTTP",async t=>{
  const {send,http,rows}=fixture(t);
  const clock=vi.spyOn(Date,"now").mockReturnValue(4102444799999);
  try {
    await expect(send({admit:()=>{clock.mockReturnValue(4102444800000);return true;}})).rejects.toThrow("openai_snapshot_unverified");
    expect(rows()).toEqual([]);
    expect(http).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it("requires review of legacy unresolved reserves that lacked an independent bound",async t=>{
  const {send,http,db}=fixture(t);
  await send();
  db.prepare("UPDATE mobile_byok_usage SET streamEvidence=?,reserved=1,created=0").run(JSON.stringify({schema:"openai-unverified-v1"}));
  const next={...current,id:"next"};
  await expect(send({current:next,fingerprint:quoteOpenAI(policy,next,messages,"proj_fixture").fingerprint})).rejects.toThrow("provider_review_required");
  expect(http).toHaveBeenCalledTimes(1);
});

for(const kind of ["expiry","tariff","project","validity"]) it(`refuses changed ${kind} after commit and records local non-dispatch`,async t=>{
  const {send,http,rows,db}=fixture(t);
  const clock=vi.spyOn(Date,"now").mockReturnValue(4102444799999);
  try {
    let observed;
    await expect(send({beforeDispatch(){
      observed={inTransaction:db.isTransaction,rows:rows()};
      if(kind==="expiry") clock.mockReturnValue(4102444800000);
      if(kind==="tariff") overrides.tariff="different";
      if(kind==="project") overrides.project="proj_other";
      if(kind==="validity") overrides.validFrom=1;
      return true;
    }})).rejects.toThrow("openai_not_dispatched");
    expect(http).not.toHaveBeenCalled();
    expect(observed).toMatchObject({inTransaction:false,rows:[{cost:null,reserved:100064}]});
    expect(rows()).toMatchObject([{cost:0,generation:null,evidenceSource:"local-not-dispatched"}]);
    expect(JSON.parse(rows()[0].streamEvidence)).toMatchObject({outcome:"not-dispatched",project:"proj_fixture",
      tariff:{id:"fixture-standard",validFrom:0,expiresAt:4102444800000}});
  } finally {
    clock.mockRestore();
    for(const key of Object.keys(overrides)) delete overrides[key];
  }
  await expect(send()).rejects.toThrow("request_exists");
  expect(http).not.toHaveBeenCalled();
});

it("does not infer non-dispatch from a synchronous HTTP failure",async t=>{
  const {send,http,rows}=fixture(t);
  http.mockImplementationOnce(()=>{throw Error("ambiguous");});
  await expect(send()).rejects.toThrow("openai_direct_outcome_unknown");
  expect(http).toHaveBeenCalledTimes(1);
  expect(rows()).toMatchObject([{cost:null,reserved:100064,evidenceSource:null}]);
});

it("leaves the hold unresolved when local non-dispatch cannot be recorded atomically",async t=>{
  const {send,db,http,rows}=fixture(t);
  db.exec("CREATE TRIGGER reject_release BEFORE UPDATE OF cost ON mobile_byok_usage BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  await expect(send({beforeDispatch:()=>false})).rejects.toThrow("fixture failure");
  expect(http).not.toHaveBeenCalled();
  expect(rows()).toMatchObject([{cost:null,reserved:100064,evidenceSource:null}]);
});

it("keeps unresolved OpenAI holds across midnight separate from settled charges", async t => {
  const {send,db}=fixture(t);
  await send();
  db.prepare("UPDATE mobile_byok_usage SET created=0").run();
  const {openAIPending,personalBreakdown}=await import("../../apps/ai-pilot/account-usage.mjs");
  expect(openAIPending(db,"bob")).toBeUndefined();
  expect(openAIPending(db,"alice")).toEqual([{model:"fixture",reserved:100064,input:2,output:3,tokens:5}]);
  db.prepare("UPDATE mobile_byok_usage SET streamEvidence=? WHERE id='send'").run("malformed");
  expect(openAIPending(db,"alice")[0]).toMatchObject({tokens:null,input:null,output:null});
  expect(personalBreakdown(db,"alice",Date.now())).toEqual([]);
  db.prepare("UPDATE mobile_byok_usage SET cost=10,created=?,input=2,output=3 WHERE id='send'").run(Date.now());
  expect(openAIPending(db,"alice")).toBeUndefined();
  expect(personalBreakdown(db,"alice",Date.now())).toMatchObject([{source:"openai-direct",cost:10,tokens:5}]);
});
