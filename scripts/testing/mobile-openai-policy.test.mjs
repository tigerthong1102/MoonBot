import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { digest, Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { mobileOpenRouter } from "../../apps/ai-pilot/mobile-openrouter.mjs";
import { openAIPriceSnapshot as price, requirePinnedOpenAIPrice as pinned } from "../../apps/ai-pilot/mobile-openai-policy.mjs";

const config = {
  enabled:true, revision:"fixture-1", provider:"openai-direct", model:"fixture-text", tier:"default", currency:"USD",
  maxInput:"3", maxOutput:"2", usdPerMillion:{input:"0.100000001",cached:"0.01",output:"0.35"}
};
const turn = {owner:"alice",thread:"thread",id:"send",provider:config.provider,payer:"personal",model:config.model,
  sessionProof:digest("fixture-session"),keyHash:digest("fixture-key")};
const invalid = "openai_policy_unavailable", conflict = "openai_policy_conflict";

test("exact decimal ceiling assumes no cache hits, rounds once, and never represents settlement",()=>{
  const snapshot = price(config,turn);
  expect(snapshot.ceilingMicros).toBe(2);
  expect(snapshot.policyHash).toBe(digest(snapshot.policy));
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(JSON.parse(snapshot.policy)).toMatchObject({...turn,tier:"default",revision:"fixture-1",
    nanoUsdPerMillion:{input:"100000001",cached:"10000000",output:"350000000"}});
  const rates = {input:"0.1",cached:"0",output:"0.3500"};
  expect(price({...config,usdPerMillion:rates},turn).ceilingMicros).toBe(1);
  expect(price({...config,usdPerMillion:{...rates,output:"0.35"}},turn)).toEqual(price({...config,usdPerMillion:rates},turn));
  expect(price({...config,maxInput:"1",maxOutput:"1",usdPerMillion:{input:"9007199254740990",cached:"0",output:"1"}},turn)
    .ceilingMicros).toBe(Number.MAX_SAFE_INTEGER);
  expect(()=>price({...config,maxInput:"1",maxOutput:"1",usdPerMillion:{input:"9007199254740991",cached:"0",output:"0.000000001"}},turn)).toThrow(invalid);
});

test("only a complete explicit price schedule and personal direct turn are supported",()=>{
  for (const key of Object.keys(config)) {
    const partial = {...config};
    delete partial[key];
    expect(()=>price(partial,turn)).toThrow(invalid);
  }
  for (const change of [{enabled:false},{currency:"EUR"},{tier:"auto"},{tier:"priority"},{revision:""},{maxInput:1},
    {maxInput:"9007199254740992"},{maxOutput:"4097"},{maxOutput:"0"},{provider:"openrouter"},{model:"other"},{extra:true}])
    expect(()=>price({...config,...change},turn)).toThrow(invalid);
  for (const change of [{payer:"managed"},{owner:""},{keyHash:""},{sessionProof:null},{provider:"openrouter"}])
    expect(()=>price(config,{...turn,...change})).toThrow(invalid);
  for (const key of ["input","cached","output"]) {
    for (const value of [undefined,null,0.1,NaN,"","-1","1e-2","01","0.0000000001","0.1 ","1,2","Infinity"])
      expect(()=>price({...config,usdPerMillion:{...config.usdPerMillion,[key]:value}},turn)).toThrow(invalid);
  }
  for (const change of [{input:"0"},{output:"0"},{cached:"1"},{audio:"1"}])
    expect(()=>price({...config,usdPerMillion:{...config.usdPerMillion,...change}},turn)).toThrow(invalid);
});

test("every identity, revision, cap and rate is bound even when the ceiling is unchanged",()=>{
  const old = price(config,turn);
  for (const patch of [{owner:"bob"},{thread:"other"},{id:"other"},{keyHash:digest("new")},{sessionProof:digest("new")}])
    expect(price(config,{...turn,...patch}).policyHash).not.toBe(old.policyHash);
  for (const patch of [{revision:"fixture-2"},{maxInput:"4"},{maxOutput:"3"},
    ...["input","cached","output"].map(key=>({usdPerMillion:{...config.usdPerMillion,[key]:"0.02"}}))])
    expect(price({...config,...patch},turn).policyHash).not.toBe(old.policyHash);
  expect(price({...config,model:"other"},{...turn,model:"other"}).policyHash).not.toBe(old.policyHash);
});

for (const addProof of [false,true]) test("existing ledger pin across writers, rollback and reopen, request proof column "+addProof,()=>{
  let separateProof;
  const dir = mkdtempSync(join(tmpdir(),"price-fixture-")), file = join(dir,"ledger.sqlite");
  const a = new Ledger(file), b = new Ledger(file);
  const old = price(config,turn), next = {...config,revision:"fixture-2"};
  const insert = (db,snapshot)=>db.prepare(`INSERT INTO mobile_byok_usage
    (owner,id,created,model,keyHash,reserved,provider,policy${separateProof?",sessionProof":""})
    VALUES (?,?,0,?,?,?,?,?${separateProof?",?":""})`).run(turn.owner,turn.id,turn.model,turn.keyHash,
      snapshot.ceilingMicros,turn.provider,snapshot.policy,...(separateProof?[turn.sessionProof]:[]));
  const check = (db,c=config,t=turn,h=old.policyHash)=>pinned(db,c,t,h);
  try {
    mobileOpenRouter(a,{},()=>{throw Error("unexpected network")});
    const columns = a.db.prepare("PRAGMA table_info(mobile_byok_usage)").all();
    const hasProof = columns.some(c=>c.name==="sessionProof");
    separateProof = addProof || hasProof;
    if (addProof && !hasProof) a.db.exec("ALTER TABLE mobile_byok_usage ADD COLUMN sessionProof TEXT");
    b.db.exec("PRAGMA busy_timeout=0");
    expect(()=>a.tx(()=>{insert(a.db,old); throw Error("rollback")})).toThrow("rollback");
    expect(()=>b.tx(()=>check(b.db))).toThrow(conflict);
    a.tx(()=>{
      insert(a.db,old);
      expect(()=>b.tx(()=>insert(b.db,price(next,turn)))).toThrow(/locked/);
      expect(check(a.db)).toEqual(old);
    });
    expect(()=>check(b.db)).toThrow(conflict);
    expect(()=>b.tx(()=>insert(b.db,price(next,turn)))).toThrow(/UNIQUE/);
    b.tx(()=>{
      expect(check(b.db)).toEqual(old);
      expect(()=>check(b.db,next)).toThrow(conflict);
      expect(()=>check(b.db,next,turn,price(next,turn).policyHash)).toThrow(conflict);
      expect(()=>check(b.db,config,{...turn,owner:"bob"})).toThrow(conflict);
      expect(()=>check(b.db,config,turn,digest("stale"))).toThrow(conflict);
    });
    for (const change of ["policy=NULL","provider='openrouter'","keyHash='other'","model='other'","reserved=0","cost=0",
      ...(separateProof?["sessionProof=NULL","sessionProof='other'"]:[])]) {
      expect(()=>a.tx(()=>{a.db.exec("UPDATE mobile_byok_usage SET "+change); check(a.db)})).toThrow(conflict);
    }
    const reopened = new Ledger(file);
    try {
      expect(reopened.tx(()=>check(reopened.db))).toEqual(old);
      expect(reopened.db.prepare("SELECT count(*) n,cost,generation FROM mobile_byok_usage").get()).toEqual({n:1,cost:null,generation:null});
    } finally { reopened.db.close() }
  } finally {
    a.db.close();
    b.db.close();
    rmSync(dir,{recursive:true});
  }
});

test("operator terms alone cannot enable an unreviewed production model",async()=>{
  const {quoteOpenAI}=await import("../../apps/ai-pilot/mobile-openai-admission.mjs");
  expect(()=>quoteOpenAI(config,turn,[{role:"user",content:"fixture"}])).toThrow("openai_snapshot_unverified");
});
