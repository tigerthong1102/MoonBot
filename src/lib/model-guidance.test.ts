import {describe,it,expect,vi,afterEach,beforeEach} from "vitest";
import {modelGuidance,priceRefreshDelay} from "./model-guidance";
import type {InstanceInfo} from "@/state/store";
import type {TokenRates} from "../../shared/openrouter-catalog-price";
const now=Date.parse("2026-12-26T12:00:00Z");
const instance=(provider:string,model:string,tokenRates?:TokenRates):InstanceInfo=>({
  displayName:provider,instanceId:provider,driverKind:"openai-compat",access:"api",snapshot:{state:"available",authenticated:true,billing:"metered"},
  models:{default:model,options:[{id:model,label:model,tokenRates}]},capabilities:{}
});
beforeEach(()=>vi.useFakeTimers().setSystemTime(now));afterEach(()=>vi.useRealTimers());
describe("model picker guidance is exact to a selectable account/model and independent of billing/effort",()=>{
  it("renders short evidence-backed strengths and separate input and output rows, no date/source or recommended mode",()=>{
    const m="gpt-6.3-astra", g=modelGuidance(instance("openai",m),m);
    expect(g?.strength).toBe("Coding · Web games");
    expect(g?.rates).toEqual(["Input: 8 USD/1M (Input ≤272k)","Output: 40 USD/1M (Input ≤272k)"]);
    expect(JSON.stringify(g)).not.toMatch(/medium|20\d\d-|source|recommended|arena/i);
  });
  it("does not preserve walled-off, sign-out, update-required, or unknown account models as suggestions",()=>{
    const i=instance("openai","gpt-6-luna");
    expect(modelGuidance(i,"another")).toBeUndefined();
    i.models.options[0]!.orgBlocked=true;
    expect(modelGuidance(i,"gpt-6-luna")).toBeUndefined();
    i.snapshot.authenticated=false;expect(modelGuidance(i,"gpt-6-luna")).toBeUndefined();
  });
  it("subscription and arbitrary custom rate sources neither imply zero nor direct USD rates",()=>{
    const q={inputUsdPerMillion:0,outputUsdPerMillion:0,expiresAt:now+60000}, m="gpt-6-luna", i=instance("openai",m,q);
    expect(modelGuidance({...i,snapshot:{...i.snapshot,billing:"subscription"}},m)?.rates).toEqual(["Not API-billed"]);
    expect(modelGuidance({...i,url:"https://proxy.example/v1"},m)?.rates).toEqual(["Price unavailable"]);
  });
  it("declines stale snapshots, partial pairs and fabricated outputs; a true zero or exact dynamic range is allowed",()=>{
    const m="m/new-model"; const get=(q:Partial<TokenRates>)=>modelGuidance(instance("openrouter",m,q as TokenRates),m)?.rates;
    expect(get({inputUsdPerMillion:0,outputUsdPerMillion:0,expiresAt:now-1})).toEqual(["Price unavailable"]);
    expect(get({inputUsdPerMillion:0,expiresAt:now+1})).toEqual(["Price unavailable"]);
    expect(get({inputUsdPerMillion:0,outputUsdPerMillion:0,expiresAt:now+1})).toEqual(["Input: ≈ 0 USD/1M","Output: ≈ 0 USD/1M"]);
    expect(get({inputUsdPerMillion:1,outputUsdPerMillion:2,maxInputUsdPerMillion:3,maxOutputUsdPerMillion:4,expiresAt:now+1})).toEqual(["Input: ≈ 1–3 USD/1M","Output: ≈ 2–4 USD/1M"]);
    expect(get({inputUsdPerMillion:1,outputUsdPerMillion:2,maxInputUsdPerMillion:3,expiresAt:now+1})).toEqual(["Price unavailable"]);
  });
  it("expires verified fallback and never maps a direct price across an aggregator",()=>{
    expect(modelGuidance(instance("openrouter","openai/gpt-6.3-astra"),"openai/gpt-6.3-astra")?.rates).toEqual(["Price unavailable"]);
    vi.setSystemTime(new Date("2027-01-02"));expect(modelGuidance(instance("openai","gpt-6-luna"),"gpt-6-luna")?.rates).toEqual(["Price unavailable"]);
  });
});

it("stale account quote cannot silently revert to an apparently exact direct snapshot",()=>{
  const model="gpt-6.3-astra", direct=instance("openai",model,{inputUsdPerMillion:5,outputUsdPerMillion:8,expiresAt:now+123});
  expect(priceRefreshDelay(direct.models.options,now)).toBe(123);
  vi.setSystemTime(now+123);
  expect(modelGuidance(direct,model)?.rates).toEqual(["Price unavailable"]);
});

it("formats tiny positive estimates as a bound, never zero; standard tier is scoped to input count",()=>{
  const r=instance("openrouter","vendor/tiny",{inputUsdPerMillion:1e-15,outputUsdPerMillion:0,expiresAt:now+5000});
  expect(modelGuidance(r,"vendor/tiny")?.rates).toEqual(["Input: ≈ <0.000001 USD/1M","Output: ≈ 0 USD/1M"]);
  const q=instance("openai","gpt-6.3-astra",{inputUsdPerMillion:8,outputUsdPerMillion:40,maxContextExclusive:272001,expiresAt:now+100});
  expect(modelGuidance(q,"gpt-6.3-astra")?.rates).toEqual(["Input: 8 USD/1M (Input ≤272k)","Output: 40 USD/1M (Input ≤272k)"]);
  expect(modelGuidance(instance("openai","gpt-5.6-terra"),"gpt-5.6-terra")?.rates).toEqual(["Input: 2 USD/1M (Input ≤272k)","Output: 12 USD/1M (Input ≤272k)"]);
  expect(modelGuidance(instance("openai","gpt-5.6-luna"),"gpt-5.6-luna")?.rates).toEqual(["Input: 0.2 USD/1M (Input ≤272k)","Output: 1.2 USD/1M (Input ≤272k)"]);
});
