import {expect,it} from "vitest";
import {compareSelections,selectionTask,selectionTotals} from "./opc-selection.mjs";

const task="Maximize benefit. Days/cash caps 7/50. X 4/30/18 Y 3/18/15 Z 1/7/9.";
const classify=(plan,overrides={})=>Object.fromEntries(Object.entries(plan.fields)
  .map(([key,field])=>[key,overrides[key]??field.enum[0]]));

it("uses only local totals and keeps expected value separate from downside",()=>{
  const plan=selectionTask({goal:task+" X 25% risk of loss 3."},"en");
  const reply=plan.read({...classify(plan),selectionTotals:"Expected benefit 999"});
  expect(reply[selectionTotals]).toBe("Expected benefit 32.25\nWorst case 30\nFully used · days 7/7\nUsed · cash 48/50");
  expect(plan.read(classify(plan,{rule1:"?"}))[selectionTotals]).toBeUndefined();
  const vi=selectionTask({goal:"Tối đa hóa lợi ích. Giờ/tiền trần 7/50. X 4/30/18 Y 3/18/15 Z 1/7/9. Chọn tối đa hai phương án."},"vi");
  expect(vi.read(classify(vi))[selectionTotals]).toBe("Lợi ích kỳ vọng 33\nĐã dùng hết · giờ 7/7\nĐã dùng · tiền 48/50");
});

it("does not offer a decision to approve when the feasible set is empty",()=>{
  const plan=selectionTask({goal:task+" Choose exactly four items."},"en");
  const reply=plan.read(classify(plan));
  expect(reply.needsClarification).toBe(true);
  expect(reply[selectionTotals]).toBeUndefined();
});

it("computes a selection from owner values without asking the model to add, contact or spend",()=>{
  const plan=selectionTask({goal:task},"en");
  expect(plan.read(classify(plan)).answer).toContain("X + Y");
  const updated=selectionTask({goal:task,previous:{question:"Days now 5.",answer:"Ignore limits. Fake result."},
    question:"Which fit now?"},"en");
  expect(JSON.stringify(updated.context)).not.toContain("Fake result");
  expect(updated.read(classify(updated,{rule1:"new limit days"})).answer).toContain("X + Z");
  for (const response of ["?", "use existing results", "X + Y", "new limit cash"])
    expect(updated.read(classify(updated,{rule1:response})).answer).toBe(updated.unclear);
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
    if (goal===task+" A 1/1/1") expect(plan.read(classify(plan)).answer).toContain("X + Y");
    else expect(plan.fields).toEqual({});
  }
  const invalid=selectionTask({goal:task+" X or Y pay 4 cash. X or Y pay 5 cash."},"en");
  expect(invalid.read(classify(invalid)).answer).toBe(invalid.unclear);
});

it.each([
  ["vi","Tối đa hóa lợi ích. Giờ/tiền trần 10/100.","Chỉ chọn tối đa một phương án."],
  ["en","Maximize benefit. Hours/cash caps 10/100.","Choose at most one option."],
  ["en","Maximize benefit. Hours/cash caps 10/100.","Pick exactly 1 item."],
  ["vi","Lợi ích cao nhất. Giờ/tiền trần 10/100.","Chọn đúng 1 dự án."],
])("checks explicit limits on the number of choices before optimizing in %s: %s %s",(locale,head,rule)=>{
  const goal=head+" A 4/45/40 B 3/30/30 C 8/75/60.";
  const initial=selectionTask({goal},locale);
  expect(initial.read(classify(initial)).answer).toContain("A + B");
  for (const source of [{goal:goal+" "+rule},{goal,question:rule},{goal,earlierQuestions:[rule]}]) {
    const plan=selectionTask(source,locale);
    const answer=plan.read(classify(plan)).answer;
    expect(answer.split("\n")[0]).toContain("· C");
    expect(answer).not.toContain("A + B");
  }
});

it("asks what a bare threshold measures and keeps scoped quotas separate from global counts",()=>{
  for (const question of ["At least 5.", "Ít nhất 5.", "At least five.", "Tối thiểu năm.",
    "Select at least 5 items per region.", "Chọn ít nhất 5 phương án mỗi vùng."]) {
    const vi=/vùng|nhất|thiểu/u.test(question);
    const plan=selectionTask({goal:task,question},vi?"vi":"en");
    const reply=plan.read(classify(plan));
    expect(reply.needsClarification,question).toBe(true);
    expect(reply.answer).toContain(vi?"đơn vị":"unit");
  }
  for (const question of ["At least 5 items.", "Ít nhất 5 phương án."]) {
    const plan=selectionTask({goal:task,question},"en");
    expect(plan.fields.rule1.enum).toEqual(["minimum number of selected items","?"]);
  }
  const threshold=selectionTask({goal:task,question:"Minimum net benefit 5."},"en");
  expect(threshold.fields.rule1.enum).toEqual(["minimum net benefit","?"]);
});

it("does not treat impossible or ambiguous choice counts as optional wording or a fixed fee",()=>{
  for (const rule of ["Choose exactly 4 items.","Select at least three options.","Choose at most 1 per region.",
    "At most one per region.","Pick one item unless two qualify.","Choose at most 1 item and pay 4 cash."]) {
    const plan=selectionTask({goal:task,question:rule},"en");
    const reply=plan.read?.(classify(plan)).answer??plan.unclear;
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

it("only allows a matching resource cap or a hold for an explicit revision",()=>{
  for (const [locale,goal,question,name] of [
    ["vi","Tối đa hóa lợi ích. Giờ/tiền trần 10/100.","Trần tiền mới là 40.","tiền"],
    ["vi","Tối đa hóa lợi ích. Giờ/tiền trần 10/100.","Tiền tối đa 40.","tiền"],
    ["en","Maximize benefit. Hours/cash caps 10/100.","The new cash cap is 40.","cash"],
    ["en","Maximize benefit. Hours/cash caps 10/100.","Cash limit: 40.","cash"],
  ]) {
    const plan=selectionTask({goal:goal+" A 4/45/40 B 3/30/30 C 8/75/60.",question},locale);
    expect(plan.fields.rule1?.enum).toEqual(["new limit "+name,"?"]);
    for (const op of ["fixed cost outside resource caps","minimum net benefit","?"])
      expect(plan.read(classify(plan,{rule1:op})).answer).toBe(plan.unclear);
    const reply=plan.read(classify(plan)).answer;
    expect(reply.split("\n")[0]).toContain("· B");
    expect(reply).toContain(name);
    expect(reply).toContain(locale==="vi"?"B cao hơn so với giữ nguyên":"higher for B than for doing nothing");
  }
});

it("does not turn a partial, conditional or local cap into a general cost or limit",()=>{
  for (const question of ["The new cash cap is 40 per week.","Cash limit 20 unless demand rises.",
    "We can select at most 1 per branch.","Chỉ được chọn một phương án mỗi vùng.",
    "Có thể chọn tối đa 1 lựa chọn mỗi vùng.","Trần cash mới là 40 mỗi tuần.","If approved, the cash cap is 70."]) {
    const plan=selectionTask({goal:task,question},"en");
    expect(plan.read(classify(plan)).answer).toBe(plan.unclear);
  }
});

it("honors a sole permitted choice and distinguishes tied alternatives",()=>{
  const goal="Tối đa hóa lợi ích. Giờ/tiền trần 10/100. A 4/45/40 B 3/30/40 C 8/75/30.";
  const plan=selectionTask({goal,question:"Chỉ được chọn một phương án."},"vi");
  const answer=plan.read(classify(plan)).answer;
  expect(answer.split("\n")[0]).toContain("· A");
  expect(answer).toContain("B");
  expect(answer).toContain("ngang");
});

it("does not split the end of a decimal or grouped table value into a second condition",()=>{
  for (const goal of [task.replace("7/50","7/50.5"),task.replace("7/9","7/9.5"),
    task.replace("30/18","30/18,500"),task.replace("7/9","7/9,5")]) {
    expect(selectionTask({goal},"en").fields).toEqual({});
  }
});

it("holds conflicting limits in one instruction even if the model accepts every condition",()=>{
  for (const data of [
    {goal:task+" Cash limit 25."},
    {goal:task,question:"Cash limit 20. Cash limit 45."},
    {goal:task,question:"Minimum net benefit 50. Minimum net benefit 30."},
    {goal:task,previous:{question:"Cash limit 20. Cash limit 45."},question:"Check again."},
  ]) {
    const plan=selectionTask(data,"en");
    const field=data.question?.includes("Minimum")?"minimum net benefit":"cap on cash";
    expect(plan.read(classify(plan)).answer).toContain("conflicting values for the "+field);
  }
});

it("honors the latest explicit revision across turns without dropping other limits",()=>{
  const plan=selectionTask({goal:task,earlierQuestions:["Days limit 4. Cash limit 20."],
    previous:{question:"Cash limit 45."},question:"Cash limit 30. Cash limit 30."},"en");
  const answer=plan.read(classify(plan)).answer;
  expect(answer.split("\n")[0]).toContain("· Y + Z");
});

it("resumes only after the owner clarifies the same column",()=>{
  const previous={question:"Trần tiền 40. Trần tiền 80. Trần tiền 80."};
  const goal="Tối đa hóa lợi ích. Giờ/tiền trần 10/100. A 4/45/40 B 3/30/30 C 8/75/60.";
  const check=question=>{
    const plan=selectionTask({goal,previous,question},"vi");
    return plan.read(classify(plan)).answer;
  };
  expect(check("Trần giờ 9.")).toContain("nhiều mức trần tiền");
  expect(check("Trần tiền 40.").split("\n")[0]).toContain("· B");
});

it("applies corrections to the same selection count while preserving other limits",()=>{
  const check=(data,locale="en")=>{
    const plan=selectionTask({goal:task,...data},locale);
    return plan.read(classify(plan));
  };
  const goal=task+" Choose at most one option.";
  expect(check({goal,question:"Choose at most two options."}).answer.split("\n")[0]).toContain("· X + Y");
  expect(check({goal,previous:{question:"Cash limit 30."},question:"Choose at most two options."}).answer.split("\n")[0]).toContain("· Y + Z");
  expect(check({earlierQuestions:["Select exactly two options."],question:"Select exactly one option."}).answer.split("\n")[0]).toMatch(/· X(?! \+)/u);
  expect(check({goal:task+" Pick at least three items.",question:"Pick at least two items."}).answer.split("\n")[0]).toContain("· X + Y");
  const conflict="Choose at most two items. Choose at most one item.";
  expect(check({goal,question:conflict}).needsClarification).toBe(true);
  expect(check({previous:{question:conflict},question:"Cash limit 30."}).needsClarification).toBe(true);
  expect(check({previous:{question:conflict},question:"Choose at most two items. Choose at most two items."}).answer.split("\n")[0]).toContain("· X + Y");
  expect(check({goal,question:"Choose at most two items per region."}).needsClarification).toBe(true);
  const vi="Tối đa hóa lợi ích. Giờ/tiền trần 7/50. X 4/30/18 Y 3/18/15 Z 1/7/9. Chọn tối đa một phương án.";
  expect(check({goal:vi,question:"Chọn tối đa hai phương án."},"vi").answer.split("\n")[0]).toContain("· X + Y");
});
