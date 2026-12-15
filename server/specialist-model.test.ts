import { expect, it } from "vitest";
import { specialistModel } from "./specialist-model.ts";
import type { ModelCatalog } from "./contracts.ts";

const allow = () => null;
const current = {instanceId:"selected-account",model:"base"};
const catalog = (ids: string[]): ModelCatalog => ({default:"base",options:ids.map(id=>({id,label:id}))});
it.each([
  ["codex","gpt-7.9-pro","gpt-7.10-pro"],
  ["claudeAgent","claude-opus-8-1","claude-opus-8-2"],
  ["other","future-2","future-3"],
])("chooses exact offered IDs per workload in one %s account", (driverKind, prior, best)=>{
  const models = catalog(["base",prior,best]);
  models.options[2].effortLevels=["medium","high","xhigh"];
  models.options.push({id:"blocked-pro",label:"blocked",orgBlocked:true},{id:"upgrade",label:"pro",needsCliUpdate:"99"},
    {id:"other",label:"pro",provider:"another account"},{id:"ollama::injected",label:"pro"});
  const engine={driverKind,models};
  expect(specialistModel(current,engine,"critical",allow)).toEqual({...current,model:best,effort:"xhigh"});
  expect(specialistModel(current,engine,"analysis",allow)).toEqual({...current,model:best,effort:"high"});
  expect(specialistModel(current,engine,"routine",allow)).toEqual(current);
  expect(specialistModel(current,engine,"critical",s=>s.model===best?"blocked":null)?.model).toBe(driverKind === "other" ? current.model : prior);
  expect(specialistModel(current,engine,"critical",()=>"unavailable")).toBeUndefined();
  expect(specialistModel(current,{...engine,enabled:false},"critical",allow)).toBeUndefined();
  expect(specialistModel({...current,model:"missing"},engine,"critical",allow)).toBeUndefined();
});
it("never upgrades a local choice to an online route",()=>{
  for(const model of ["base","local::base"]){
    const models=catalog([model,"better-pro"]);
    const driverKind=model==="base"?"ollama":"codex";
    expect(specialistModel({...current,model},{driverKind,models},"critical",allow)).toEqual({...current,model});
  }
});

it("uses a comparable version before falling back to a smaller model, even with an interleaved catalog", () => {
  const models = catalog(["base", "orion-3-pro","vega-5-pro","orion-10-pro","orion-11-mini"]);
  const engine = {driverKind:"vendor", models};
  models.options[3].effortLevels = ["max", "high"];
  expect(specialistModel(current,engine,"critical",allow)).toEqual({...current,model:"orion-10-pro",effort:"max"});
  expect(specialistModel(current,engine,"critical",s=>s.effort?"blocked":null)).toEqual({...current,model:"orion-10-pro"});
});
