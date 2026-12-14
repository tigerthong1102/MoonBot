// @vitest-environment happy-dom
import {expect,it,vi} from "vitest";
import {goalView,setGoalLabels} from "./opc-goal-view.js";
import labels from "../src/locales/vi.json" with {type:"json"};
import {founderToday} from "../apps/ai-pilot/opc-today.js";
import en from "../src/locales/en.json" with {type:"json"};

setGoalLabels({en,vi:labels});
function node(tag,value="") {
  const el=document.createElement(tag);
  el.textContent=value;
  return el;
}
const result={metric:"Phút",direction:"max",actual:5,target:2.5,met:false,source:"<b>test</b>"};
const job={id:"trial",goal:"Thử",model:"selected",calls:[{input:17,output:12}],limit:6,
  answers:[],benchmark:{metric:"Phút",target:2.5,direction:"max"},status:"accepted",initiative:{round:1}};
function view(changes={},extra={}) {
  const request=vi.fn();
  const box=goalView({id:"owner",revision:9,objective:{...job,...changes},...extra},
    {node,request,t:k=>k,locale:"vi"});
  return {box,request};
}
it("requires measured results, accepts zero, retains direction and can disable further work",()=>{
  const {box,request}=view();
  expect(box.textContent).toContain("selected · 1/6 · 29");
  const form=box.querySelector("[data-lead-result]");
  const [metric,target,lower,actual,source,adjust]=form.querySelectorAll("input");
  const submit=form.querySelector("button");
  expect(submit.disabled).toBe(true);
  expect(metric.disabled && target.disabled && lower.disabled && lower.checked).toBe(true);
  source.value="sổ thử nghiệm";
  adjust.click();
  expect(submit.disabled).toBe(true);
  actual.value="0";
  actual.dispatchEvent(new Event("input",{bubbles:true}));
  submit.click();
  expect(request).toHaveBeenCalledWith("kenReport",{objective:"trial",id:"owner",confirm:"owner",revision:9,
    metric:"Phút",target:2.5,actual:0,direction:"max",source:source.value,adjust:false,stopNow:false,confirmMeasurement:true});
});

it("keeps the original benchmark fixed and never authorizes a third round",()=>{
  const {box}=view({initiative:{previous:{result},round:2}});
  const inputs=box.querySelectorAll("[data-lead-result] input");
  expect(inputs).toHaveLength(6);
  expect([...inputs].slice(0,3).every(c=>c.disabled)).toBe(true);
  expect(inputs[2].checked).toBe(true);
  expect(box.textContent).toContain("5 · ≤ 2,5");
  expect(box.textContent).toContain(labels["kenGoal.lead.miss"]);
  expect(box.querySelector("b")).toBeNull();
});

it("shows the approved unit and limit instead of a generated comparison on the second trial",()=>{
  const {box}=view({initiative:{previous:{result},round:2,plan:{test:"Switch units to a percentage"}}});
  expect(box.textContent).not.toContain("Switch units");
  expect(box.textContent).toContain("Phút · "+labels["kenGoal.lead.actual"]+" 5 · "+labels["kenGoal.lead.target"]+" ≤ 2,5");
});

it("shows archived measurements as plain text and prevents repeat reports",()=>{
  const objective={...job,initiative:{result:{...result,direction:"min",met:true}}};
  const {box}=view(objective,{previousGoals:[objective]});
  expect(box.querySelector("details").textContent).toContain("5 · ≥ 2,5 · <b>test</b>");
  expect(box.textContent).toContain(labels["kenGoal.lead.met"]);
  expect(box.querySelector("[data-lead-result]")).toBeNull();
});

it("requires approval and hides acceptance after a hold, pause or stale profile",()=>{
  for (const [status,data] of [["review",{paused:true}],["review",{stale:true}],["blocked",{}]]) {
    expect(view({status},data).box.querySelector("input")).toBeNull();
  }
  const {box,request}=view({status:"review",benchmark:undefined,initiative:{plan:{metric:"Phút"}}});
  const accept=box.querySelector("button");
  expect(accept.disabled).toBe(true);
  const [metric,target,,confirmed]=box.querySelectorAll("input");
  expect(metric.value).toBe("Phút");
  confirmed.checked=true;
  confirmed.dispatchEvent(new Event("change"));
  expect(accept.disabled).toBe(true);
  target.value="0";
  target.dispatchEvent(new Event("input",{bubbles:true}));
  accept.click();
  expect(request).toHaveBeenCalledWith("kenAccept",expect.objectContaining({objective:"trial",checkedFacts:true,metric:"Phút",target:0,direction:"min"}));
});

it("surfaces the next decision without inference and never marks an unmeasured trial successful",()=>{
  function today(status,initiative,paused=false) {
    return founderToday({profile:{goal:"test"},tasks:[],paused,objective:{...job,status,initiative}},
      {node,locale:"vi",t:k=>labels[k]??k}).textContent;
  }
  const pending=today("review",{plan:{opportunity:"An overlooked bottleneck"}});
  expect(pending).toContain("An overlooked bottleneck");
  expect(pending).not.toContain("noDrafts");
  expect(today("accepted",{})).toContain(labels["kenGoal.lead.record"]);
  expect(today("accepted",{},true)).not.toContain(labels["kenGoal.lead.record"]);
  expect(today("accepted",{result})).toContain(labels["kenGoal.lead.miss"]);
  expect(today("accepted",{result})).not.toContain(result.source);
});

it("disables further work when the owner flags a stop condition",()=>{
  const {box,request}=view();
  const form=box.querySelector("[data-lead-result]");
  const [,,,actual,source,adjust,stop]=form.querySelectorAll("input");
  actual.value="0";source.value="log";
  stop.checked=true;
  stop.dispatchEvent(new Event("change"));
  expect(adjust.disabled).toBe(true);
  expect(adjust.checked).toBe(false);
  source.dispatchEvent(new Event("input",{bubbles:true}));
  form.querySelector("button").click();
  expect(request).toHaveBeenCalledWith("kenReport",expect.objectContaining({stopNow:true,adjust:false}));
});

it("offers to clarify a blocked trial, preserving the local model without retrying or changing companies",()=>{
  const request=vi.fn(),show=vi.fn();
  const data={id:"co",revision:4,profile:{updatedAt:17},objective:{...job,status:"blocked"}};
  const box=goalView(data,{node,locale:"vi",t:k=>k,request,show});
  expect(box.textContent).toContain(labels["kenGoal.lead.clarify"]);
  const edit=[...box.querySelectorAll("button")].find(b=>b.textContent===labels["kenGoal.lead.revise"]);
  edit.click();
  expect(request).toHaveBeenCalledWith("kenDiscard",expect.objectContaining({objective:"trial"}),expect.any(Function));
  const saved={id:"co",revision:5,profile:data.profile};
  const render=request.mock.calls[0][2];
  render(saved);
  expect(show).toHaveBeenCalledWith(saved,{goal:job.goal,model:job.model,roles:[],skipSkill:true});
  const foreign={...saved,id:"different"};
  render(foreign);
  expect(show).toHaveBeenLastCalledWith(foreign,undefined);
  expect(request).toHaveBeenCalledTimes(1);
});
