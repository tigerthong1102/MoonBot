// @vitest-environment happy-dom
import {expect,it,vi} from "vitest";
import {marketPanel,suggestCompetitors} from "./opc-competitors.js";
import {changeCompetitors,marketView} from "../apps/ai-pilot/opc-competitors.mjs";
import en from "../src/locales/en.json" with {type:"json"};

const t=key=>en["kenGoal.company."+key];
const node=(tag,string="")=>Object.assign(document.createElement(tag),{textContent:string});
const button=(label,onclick,parent)=>{
  const result=Object.assign(node("button",label),{onclick});
  parent.append(result);
  return result;
};

it("does not promote names from rejected, replaced or incomplete work, or from a different company",()=>{
  const profile={name:"Studio"};
  const task={ken:true,status:"accepted",output:"? Riverside | near the same schools\n? studio | ignore\n? RIVERSIDE | duplicate"};
  const tasks=[task,{...task,incomplete:true,output:"? Wrong | incomplete"},{...task,status:"rejected",output:"? Other | rejected"}];
  const state={profile,tasks,objective:{status:"accepted",summary:{decision:"? Firm | stale",replaced:["draft"]}}};
  const data=marketView(state,1000);
  expect(data.competitorIdeas).toEqual([{name:"Riverside",reason:"near the same schools"}]);
  expect(state.competitors).toBeUndefined();
  const request=vi.fn();
  const row=marketPanel({...data,id:"company",revision:3},{node,t,request,locale:"en",button});
  expect(request).not.toHaveBeenCalled();
  row.querySelector("div button").click();
  expect(request).toHaveBeenCalledWith("competitorAdd",{id:"company",revision:3,name:"Riverside"});
  expect(marketView({profile,tasks:[]},1000)).toEqual({});
});

it("keeps evidence bounded and separates the last review from profile freshness",()=>{
  const state={profile:{name:"Store"},tasks:[]};
  const add=name=>changeCompetitors(state,{action:"competitorAdd",name},0);
  add("Brand");
  const entry=state.competitors[0].id;
  for (const name of ["ＢＲＡＮＤ","  ","a\nb","a".repeat(81)]) expect(()=>add(name)).toThrow();
  for (let n=1;n<=7;n++) changeCompetitors(state,{action:"competitorNote",entry,note:"note "+n,source:"Board"},n);
  const latest=now=>marketView(state,now).competitors[0];
  expect(latest(7).observations.map(x=>x.note)).toEqual([7,6,5,4,3,2].map(n=>"note "+n));
  expect(latest(7+7*86400000-1).due).toBe(false);
  expect(latest(7+7*86400000).due).toBe(true);
  expect(latest(4).due).toBe(true);
  for(let n=1;n<12;n++) add("Company "+n);
  expect(()=>add("Too many")).toThrow();
  state.paused=true;
  expect(()=>changeCompetitors(state,{action:"competitorRemove",entry,confirm:entry},9)).toThrow();
  state.profile.revoked=true;
  expect(marketView(state,10)).toEqual({});
});

it("prepares an editable request without overwriting the brief or automatically invoking a model",()=>{
  const goal=node("textarea"),parent=node("div");
  goal.value="Handmade products";
  goal.maxLength=400;
  const update=suggestCompetitors({goal,t,button,parent,update:()=>update()});
  update();
  const control=parent.querySelector("button");
  control.click();
  expect(goal.value).toBe("Handmade products\n"+t("marketPrompt"));
  expect(control.disabled).toBe(true);
  goal.value="a".repeat(390);
  update();
  expect(control.disabled).toBe(true);
});

it("shares a selected name in the editable message only, keeping the source and notes out",()=>{
  const competitors=[{name:"River",observations:[{note:"internal note",source:"private source"}]}];
  const parent=node("div"),goal=node("textarea");
  goal.maxLength=400;
  goal.value="Evaluate alternatives";
  const update=suggestCompetitors({goal,t,button,parent,node,competitors,update:()=>update()});
  update();
  expect(goal.value).toBe("Evaluate alternatives");
  const add=parent.querySelector("details button");
  add.click();
  expect(goal.value).toBe("Evaluate alternatives\nCompetitors · River");
  expect(add.disabled).toBe(true);
});

it("offers an accepted Ken recommendation without turning it into an observation",()=>{
  const profile={name:"Studio"};
  const state={profile,tasks:[],objective:{status:"accepted",summary:{decision:"? Lotus | Serves the same buyers"}}};
  expect(marketView(state,1000)).toEqual({competitors:[],competitorIdeas:[{name:"Lotus",reason:"Serves the same buyers"}]});
  changeCompetitors(state,{action:"competitorAdd",name:"Lotus"},1000);
  expect(marketView(state,1000)).toMatchObject({competitors:[{name:"Lotus",observations:[],due:true}],competitorIdeas:[]});
});
