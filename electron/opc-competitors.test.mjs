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
  const task={ken:true,status:"accepted",question:"Riverside near the same schools in Leeds\n? Name | Leeds | proof",
    output:"? Riverside | Leeds | near the same schools in Leeds\n? studio | Leeds | ignore\n? RIVERSIDE | Leeds | duplicate"};
  const tasks=[task,{...task,incomplete:true,output:"? Wrong | incomplete"},{...task,status:"rejected",output:"? Other | rejected"}];
  const state={profile,tasks,marketArea:"Leeds",objective:{status:"accepted",summary:{decision:"? Firm | stale",replaced:["draft"]}}};
  const data=marketView(state,1000);
  expect(data.competitorIdeas).toEqual([{name:"Riverside",reason:"near the same schools in Leeds"}]);
  expect(state.competitors).toBeUndefined();
  const request=vi.fn();
  const row=marketPanel({...data,id:"company",revision:3},{node,t,request,locale:"en",button});
  expect(request).not.toHaveBeenCalled();
  expect(row.querySelector("h4").textContent).toBe(t("marketIdeas"));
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
  const update=suggestCompetitors({goal,t,button,parent,marketArea:"Leeds",update:()=>update()});
  update();
  const control=parent.querySelector("button");
  control.click();
  expect(goal.value).toBe("Handmade products\n"+t("marketPrompt").replace("◇","Leeds"));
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
  const state={profile,tasks:[],marketArea:"City A",objective:{status:"accepted",
    goal:"Lotus serves City A buyers\n? Name | City A | evidence",summary:{decision:"? Lotus | City A | serves City A buyers"}}};
  expect(marketView(state,1000)).toEqual({competitors:[],competitorIdeas:[{name:"Lotus",reason:"serves City A buyers"}]});
  changeCompetitors(state,{action:"competitorAdd",name:"Lotus"},1000);
  expect(marketView(state,1000)).toMatchObject({competitors:[{name:"Lotus",observations:[],due:true}],competitorIdeas:[]});
});

it("accepts delivery into the approved market and drops unsupported, out-of-area and outdated suggestions",()=>{
  const area="Bến Tre, VN";
  const question=["Vựa A giao sỉ Bến Tre, VN", "Vựa B chỉ giao Huế, VN", "Vựa C ở xa, giao Bến Tre, VN trong ngày",
    "? Tên | Bến Tre, VN | bằng chứng"].join("\n");
  const output=["? Vựa A | Bến Tre, VN | giao sỉ Bến Tre, VN", "? Vựa B | Huế, VN | chỉ giao Huế, VN",
    "? Vựa B | Bến Tre, VN | chỉ giao Huế, VN", "? Vựa B | Bến Tre, VN | giao Bến Tre, VN",
    "? Vựa D | Bến Tre, VN | giao sỉ Bến Tre, VN", "? Vựa C | Bến Tre, VN | ở xa, giao Bến Tre, VN trong ngày"].join("\n");
  const task={ken:true,status:"accepted",question,output};
  const state={profile:{name:"Vựa thử"},location:{city:"Huế",country:"VN"},tasks:[task]};
  const ideas=()=>marketView(state,12).competitorIdeas?.map(x=>x.name)??[];
  expect(ideas()).toEqual([]);
  const save=area=>changeCompetitors(state,{action:"competitorArea",area},0);
  for (const invalid of [" ","bad|input","a\nb","a".repeat(91),1]) expect(()=>save(invalid)).toThrow();
  save(area.normalize("NFD"));
  expect(ideas()).toEqual(["Vựa A","Vựa C"]);
  expect(marketView(state,12).competitorIdeas[1].reason).toBe("ở xa, giao Bến Tre, VN trong ngày");
  state.tasks=[{...task,output:output.replace("ở xa, ","")}];
  expect(ideas()).toEqual(["Vựa A"]);
  for (const override of [{status:"rejected"},{incomplete:true},{question:question.split("\n")[0]}]) {
    state.tasks=[{...task,...override}];
    expect(ideas()).toEqual([]);
  }
  state.tasks=[task];
  changeCompetitors(state,{action:"competitorAdd",name:"Vựa A"},8);
  const entry=state.competitors[0].id;
  changeCompetitors(state,{action:"competitorNote",entry,note:"Giao sỉ",source:"Sổ thử"},10);
  expect(marketView(state,12).competitors[0].due).toBe(false);
  save("Huế, VN");
  expect(ideas()).toEqual([]);
  const old=marketView(state,12).competitors[0];
  expect(old.due).toBe(true);
  expect(old.observations[0].area.normalize("NFC")).toBe(area);
  save("");
  expect(state.marketArea).toBeUndefined();
});

it("opens the service area editor instead of guessing from a legal address",()=>{
  const parent=node("div"),goal=node("textarea"),request=vi.fn();
  const market=marketPanel({id:"shop",revision:1,location:{city:"Lyon"}},{node,t,button,request,locale:"en"});
  parent.append(market);
  const update=suggestCompetitors({goal,t,button,parent,node,update:()=>update()});
  parent.lastChild.click();
  expect(market.open).toBe(true);
  const input=market.querySelector("input");
  expect(input.value).toBe("");
  expect(goal.value).toBe("");
  expect(request).not.toHaveBeenCalled();
  input.value="Arles, France";
  input.dispatchEvent(new Event("input"));
  market.querySelector("button").click();
  expect(request).toHaveBeenCalledWith("competitorArea",{id:"shop",revision:1,area:"Arles, France"});
});

it("passes market constraints to planning, independent analysis, audit and final review",async()=>{
  const {kenTurn}=await import("../apps/ai-pilot/commercial/ken-team.mjs");
  const state={text:"Wholesale only within 12 km\n? Name | Bến Tre, VN | coverage evidence",
    history:[],roles:[{name:"Analyst",task:"Check service",independent:true}]};
  for(const step of [0,1,2,3]) {
    const {body}=kenTurn(state,step);
    expect(body.messages[0].content).toContain("radius, channel, delivery time");
    expect(body.messages[0].content).toContain("ask separately without a candidate line");
    expect(JSON.parse(body.messages[1].content).brief).toBe(state.text);
  }
  const {body}=kenTurn({text:"Which accounts overlap?",history:[]},0);
  expect(body.messages[0].content).toContain("Never infer reach from headquarters");
  expect(body.messages[0].content).not.toContain("Bến Tre");
});

it("binds structured local choices to unique owner evidence even when the model paraphrases the answer",()=>{
  const area="Bến Tre, VN";
  const goal=["Vựa Mận giao sỉ toàn vùng Bến Tre, VN lúc 6h.", "Vựa Đào chỉ giao Huế, VN.", "? Tên | Bến Tre, VN | trích dẫn"].join("\n");
  const objective={status:"accepted",goal,marketNames:["Vựa Mận","Vựa Đào","Vựa X"],
    summary:{decision:"Vựa Mận giao lúc 6h. Chưa đủ căn cứ cho Vựa Đào và Vựa X."}};
  const state={profile:{name:"Shop"},marketArea:area,tasks:[],objective};
  expect(marketView(state,21).competitorIdeas).toEqual([{name:"Vựa Mận",reason:goal.split("\n")[0]}]);
  objective.marketNames=["Vựa Mận | Bến Tre, VN | Giao sỉ toàn vùng Bến Tre, VN lúc 6h"];
  expect(marketView(state,22).competitorIdeas).toEqual([{name:"Vựa Mận",reason:goal.split("\n")[0]}]);
  for (const invalid of ["Vựa Mận | Huế, VN | giao sỉ", "Vựa Mận | Bến Tre, VN | bán lẻ", "Vựa Mận | Huế"]) {
    objective.marketNames=[invalid];
    expect(marketView(state,22)).toEqual({});
  }
  objective.marketNames=[];
  expect(marketView(state,22)).toEqual({});
  objective.marketNames=["Vựa Mận"];
  objective.goal+="\nVựa Mận ngừng giao Bến Tre, VN.";
  expect(marketView(state,23)).toEqual({});
});

it.each([
  ["Quận 1","Sen","Sen giao ở Quận 10 trước 7 giờ","giao ở Quận 1"],
  ["Bến Tre","Sen","Sen chỉ giao ở Bến Tre sau 9 giờ.","giao ở Bến Tre"],
  ["Huế","Mai","TomorrowMai giao sỉ tại Huế","giao sỉ tại Huế"],
  ["Leeds","Lotus","Lotus delivers in Leeds\nLotus no longer delivers in Leeds","delivers in Leeds"],
  ["Bến Tre","Sen","Sen không giao ở Bến Tre","giao ở Bến Tre"],
  ["York","York Bakery","York Bakery delivers to Leeds","York Bakery delivers to Leeds"],
  ["District 1","Lotus","Lotus serves District 10","serves District 10"],
])("rejects partial or conflicting evidence for %s and %s in %s",(area,name,row,quote)=>{
  const question=row+"\n? Name | "+area+" | proof";
  const output="? "+name+" | "+area+" | "+quote;
  const state={profile:{name:"Warehouse"},marketArea:area,tasks:[]};
  const task={ken:true,status:"accepted",question,output};
  expect(marketView({...state,tasks:[task]},0)).toEqual({});
  const objective={status:"accepted",goal:question,marketNames:[output],summary:{decision:output}};
  expect(marketView({...state,objective},0)).toEqual({});
});

it("checks the whole area for bare names and retains the complete seller evidence in Japanese",()=>{
  const marketArea="名古屋市";
  const objective={status:"accepted",goal:"果物市は名古屋市へ配達。\n? 店 | 名古屋市 | 根拠",
    marketNames:["果物市"],summary:{decision:"果物市は名古屋市へ配達。"}};
  const state={profile:{name:"Warehouse"},marketArea,tasks:[],objective};
  expect(marketView(state,0).competitorIdeas).toEqual([{name:"果物市",reason:"果物市は名古屋市へ配達。"}]);
  objective.goal="果物市 · 名古屋市。\n? 店 | 名古屋市 | 根拠";
  expect(marketView(state,0)).toEqual({});
  objective.goal="果物市 delivers to District 10.\n? Name | District 1 | proof";
  expect(marketView({...state,marketArea:"District 1"},0)).toEqual({});
});

it.each(["managed","local"])("uses only the latest accepted assessment in this market (%s)",mode=>{
  const area="Bến Tre, VN";
  const template="\n? Tên | Bến Tre, VN | chứng cứ";
  const question="Vựa Sen giao sỉ Bến Tre, VN lúc 6h."+template;
  const output="? Vựa Sen | Bến Tre, VN | giao sỉ Bến Tre, VN lúc 6h.";
  const previous={ken:true,status:"accepted",question,output};
  function ideas(next,reply="Chưa đủ thông tin.") {
    const state={profile:{name:"Shop"},marketArea:area,tasks:[]};
    changeCompetitors(state,{action:"competitorAdd",name:"Vựa chủ đã lưu"},0);
    if (mode==="local") {
      state.objective={status:"accepted",goal:question,marketNames:["Vựa Sen"],summary:{decision:output},
        room:[{status:"answered",question:next,answer:reply}]};
    } else state.tasks=[{...previous,question:next,output:reply},previous];
    const data=marketView(state,2);
    expect(data.competitors.map(c=>c.name)).toEqual(["Vựa chủ đã lưu"]);
    return data.competitorIdeas.map(c=>c.name);
  }
  expect(ideas("Tính chi phí vận chuyển.")).toEqual(["Vựa Sen"]);
  expect(ideas("So sánh ở Huế.\n? Tên | Huế, VN | chứng cứ")).toEqual(["Vựa Sen"]);
  expect(ideas("Đính chính. Vựa Sen giờ chỉ giao ở Huế.")).toEqual([]);
  expect(ideas("Không còn nơi nào giao sỉ trước 7 giờ."+template)).toEqual([]);
  expect(ideas("Vựa Mận giao sỉ Bến Tre, VN lúc 5h."+template,
    "? Vựa Mận | Bến Tre, VN | giao sỉ Bến Tre, VN lúc 5h.")).toEqual(["Vựa Mận"]);
});

it("does not reuse a candidate after an owner records newer information about that seller",()=>{
  const task={ken:true,status:"accepted",question:"Sen delivers to Leeds\n? Name | Leeds | evidence",
    output:"? Sen | Leeds | delivers to Leeds",outcome:"Sen no longer delivers here."};
  const state={profile:{name:"Store"},marketArea:"Leeds",tasks:[task]};
  expect(marketView(state,1)).toEqual({});
  task.outcome="Sent invoices";
  expect(marketView(state,2).competitorIdeas.map(c=>c.name)).toEqual(["Sen"]);
});

it("retains a founder's correction when Ken fails to answer or a new reply is awaiting review",()=>{
  const question="Sen delivers to Leeds\n? Name | Leeds | evidence";
  const output="? Sen | Leeds | delivers to Leeds";
  const state={profile:{name:"Warehouse"},marketArea:"Leeds",tasks:[]};
  const correction="Sen no longer serves us.";
  for (const status of ["unverified","failed"]) {
    const room=[{question:correction,status,answer:output}];
    const objective={status:"accepted",goal:question,marketNames:["Sen"],summary:{decision:output},room};
    expect(marketView({...state,objective},2)).toEqual({});
  }
  const prior={ken:true,status:"accepted",question,output};
  for (const status of ["review","rejected"]) {
    const tasks=[{...prior,question:correction,status},prior];
    expect(marketView({...state,tasks},2)).toEqual({});
  }
});
