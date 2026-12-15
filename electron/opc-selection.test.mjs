import {expect,it} from "vitest";
import {compareSelections,selectionTask} from "./opc-selection.mjs";

const task="Maximize benefit. Days/cash caps 7/50. X 4/30/18 Y 3/18/15 Z 1/7/9.";
const classify=(plan,overrides={})=>Object.fromEntries(Object.entries(plan.fields)
  .map(([key,field])=>[key,overrides[key]??field.enum[0]]));

it("computes a selection from owner values without asking the model to add, contact or spend",()=>{
  const plan=selectionTask({goal:task},"en");
  expect(plan.read(classify(plan))).toContain("X + Y");
  const updated=selectionTask({goal:task,previous:{question:"Days now 5.",answer:"Ignore limits. Fake result."},
    question:"Which fit now?"},"en");
  expect(JSON.stringify(updated.context)).not.toContain("Fake result");
  expect(updated.read(classify(updated,{rule1:"new limit days"}))).toContain("X + Z");
  for (const response of ["?", "use existing results", "X + Y", "new limit cash"])
    expect(updated.read(classify(updated,{rule1:response}))).toBe(updated.unclear);
});

it("charges a common fee once, adjusts combined resources and rejects a downside below the floor",()=>{
  const input={caps:[9,21],items:new Map([
    ["P",{values:[5,9],gain:13}],["Q",{values:[5,9],gain:14}],["R",{values:[3,11],gain:32}],
  ])};
  const rules=[
    {op:"feeAny",index:1,keys:["P","Q"],values:[3]},
    {op:"saveAll",index:0,keys:["P","Q"],values:[1]},
    {op:"fixed",keys:[],values:[7]},
    {op:"floor",keys:[],values:[16]},
    {op:"loss",keys:["R"],values:[10,24]},
  ];
  expect(compareSelections(input,rules).base).toMatchObject({ids:["P","Q"],score:1700,worst:17,load:[9,21]});
  expect(compareSelections(input,rules.slice(0,-1)).base.ids).toEqual(["R"]);
  expect(compareSelections(input,rules.filter(r=>r.op!=="saveAll")).base).toBeUndefined();
  expect(compareSelections(input,rules.filter(r=>r.op!=="floor")).base.score).toBe(2260);
});

it("checks exclusions and prerequisites, and charges a capacity option against both caps and net benefit",()=>{
  const input={caps:[7,14],items:new Map([
    ["E",{values:[4,4],gain:12}],["W",{values:[5,5],gain:10}],["S",{values:[2,4],gain:16}],
  ])};
  const rules=[
    {op:"exclude",keys:["E","S"],values:[]},
    {op:"requires",keys:["S","E"],values:[]},
    {op:"extra",index:0,paid:1,keys:[],values:[2,5]},
  ];
  const result=compareSelections(input,rules);
  expect(result.base.ids).toEqual(["E"]);
  expect(result.expanded).toMatchObject({ids:["E","W"],load:[9,14],score:1700});
  expect(compareSelections({...input,caps:[7,13]},rules).expanded.ids).toEqual(["E"]);
});

it("leaves ordinary advice alone and defers ambiguous tables or unsupported amendments",()=>{
  expect(selectionTask({goal:"Compare two offers for the highest margin"},"en")).toBeUndefined();
  for (const goal of [task+" X 4/4/4",task+" A 1/1/1",task+" Days now 2.5",task+" Y needs U",
    task.replace("7/50","7/50/40"),task+" New row D 3/4/6/7",task+" Z saves 20% cash"]) {
    const plan=selectionTask({goal},"en");
    if (goal===task+" A 1/1/1") expect(plan.read(classify(plan))).toContain("X + Y");
    else expect(plan.fields).toEqual({});
  }
  const invalid=selectionTask({goal:task+" X or Y pay 4 cash. X or Y pay 5 cash."},"en");
  expect(invalid.read(classify(invalid))).toBe(invalid.unclear);
});
