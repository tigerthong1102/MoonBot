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

it.each([
  ["vi","Tối đa hóa lợi ích. Giờ/tiền trần 10/100.","Chỉ chọn tối đa một phương án."],
  ["en","Maximize benefit. Hours/cash caps 10/100.","Choose at most one option."],
  ["en","Maximize benefit. Hours/cash caps 10/100.","Pick exactly 1 item."],
  ["vi","Lợi ích cao nhất. Giờ/tiền trần 10/100.","Chọn đúng 1 dự án."],
])("checks explicit limits on the number of choices before optimizing in %s: %s %s",(locale,head,rule)=>{
  const goal=head+" A 4/45/40 B 3/30/30 C 8/75/60.";
  const initial=selectionTask({goal},locale);
  expect(initial.read(classify(initial))).toContain("A + B");
  for (const source of [{goal:goal+" "+rule},{goal,question:rule},{goal,earlierQuestions:[rule]}]) {
    const plan=selectionTask(source,locale);
    const answer=plan.read(classify(plan));
    expect(answer.split("\n")[0]).toContain("· C");
    expect(answer).not.toContain("A + B");
  }
});

it("does not treat impossible or ambiguous choice counts as optional wording or a fixed fee",()=>{
  for (const rule of ["Choose exactly 4 items.","Select at least three options.","Choose at most 1 per region.",
    "At most one per region.","Pick one item unless two qualify.","Choose at most 1 item and pay 4 cash."]) {
    const plan=selectionTask({goal:task,question:rule},"en");
    const reply=plan.read?.(classify(plan))??plan.unclear;
    expect(reply).not.toContain("Conditional recommendation");
  }
});

it("checks every subset against independent cardinality and capacity calculations",()=>{
  const items=new Map([["A",{values:[2,6],gain:6}],["B",{values:[4,1],gain:7}],["C",{values:[5,4],gain:8}]]);
  for (const op of ["maximum","minimum","exact"]) for (let count=0;count<=4;count++)
    for (let hours=0;hours<=12;hours++) for(let cash=0;cash<=12;cash++) {
      const options=[[0,0,0,0],[1,2,6,6],[1,4,1,7],[1,5,4,8],[2,6,7,13],[2,7,10,14],[2,9,5,15],[3,11,11,21]];
      const feasible=options.filter(([size,h,c])=>h<=hours && c<=cash &&
        (op==="maximum"?size<=count:op==="minimum"?size>=count:size===count));
      const best=compareSelections({items,caps:[hours,cash]},[{op,keys:[],values:[count]}]).base;
      expect(best?.score).toBe(feasible.length?Math.max(...feasible.map(row=>row[3]))*100:undefined);
    }
});
