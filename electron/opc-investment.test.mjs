// @vitest-environment happy-dom
import {readFileSync} from "node:fs";
import {it,expect,vi} from "vitest";
import {investmentPanel,previousAnswers,regionName} from "./opc-investment.js";
import {openTurn} from "./opc-room.mjs";
import {skillPanel} from "./opc-skill-view.js";
import {roomPanel} from "./opc-room-view.js";
import {marketGuidance} from "../apps/ai-pilot/opc-market-guidance.mjs";
import {companyText} from "../apps/ai-pilot/opc-copy.js";
import {goalView,setGoalLabels} from "./opc-goal-view.js";
import en from "../src/locales/en.json" with {type:"json"};
import vn from "../src/locales/vi.json" with {type:"json"};
import translations from "../shared/localization/ken-investment.json" with {type:"json"};
import registry from "../shared/localization/registry.json" with {type:"json"};

const t=k=>en[k],label=k=>t("kenGoal.invest."+k);
function node(tag,text=""){
  const el=document.createElement(tag);
  el.textContent=text;
  return el;
}
const toggle=parent=>parent.querySelector('input[type="checkbox"]');
function type(parent,key,value) {
  const input=parent.querySelector('[data-invest="'+key+'"]');
  input.value=value;
  input.dispatchEvent(new Event("input",{bubbles:true}));
}
it("offers a region only on opt-in and lets an explicit market replace it",()=>{
  history.replaceState(null,"","/?region=VN");
  try {
    const parent=node("div");
    const panel=investmentPanel(parent,{node,t,locale:"en",onChange:()=>{}});
    expect(panel.compose("  My plan ")).toBe("My plan");
    toggle(parent).click();
    const suggestion=regionName("VN","en");
    expect(suggestion).toBeTruthy();
    expect(panel.compose("")).toBe(label("title")+"\n"+label("region")+" · "+suggestion);
    type(parent,"market"," Japan ");
    type(parent,"risk","No debt");
    expect(panel.compose("Plan")).toBe("Plan\n"+label("title")+"\n"+label("market")+" · Japan\n"+label("risk")+" · No debt");
    const view=node("div");
    const draft=investmentPanel(view,{node,t,locale:"en",draft:panel.snapshot(),onChange:()=>{}});
    expect(draft.compose("")).toBe(panel.compose(""));
    toggle(parent).click();
    expect(panel.compose("Plan")).toBe("Plan");
    type(view,"market","France");
    expect(draft.compose("")).not.toContain("Japan");
  } finally {history.replaceState(null,"","/");}
});
it("does not infer a region from language or pick a trial portfolio",()=>{
  for(const region of ["",null,"en_US","VN ","ZZ","vn"]) expect(regionName(region,"en")).toBe("");
  expect(regionName("DE","vi")).toBe("Đức");
  const view=node("div");
  const panel=investmentPanel(view,{node,t,locale:"vi",onChange:()=>{}});
  toggle(view).click();
  expect(panel.compose("")).toBe(vn["kenGoal.invest.title"]);
  expect(view.querySelector("button")).toBeNull();
});
it("keeps previous answers private until explicitly reused in this room and blocks truncation",()=>{
  const launch=vi.fn();
  const button=(label,action,parent)=>{
    const btn=node("button",label);
    btn.onclick=action;
    parent.append(btn);
    return btn;
  };
  const goal=[label("title"),label("region")+" · Canada",label("assets")+" · ETF",label("risk")+" · 2%"].join("\n");
  const room=roomPanel({advisory:true,answers:[],goal,model:"chosen",limit:2},{node,t,locale:"en",launch,button});
  const send=room.lastElementChild;
  expect(send.disabled).toBe(true);
  toggle(room).click();
  expect(room.querySelector('[data-invest="risk"]').value).toBe("");
  room.querySelector("button").click();
  type(room,"market","Singapore");
  type(room,"style","X".repeat(410));
  expect(send.disabled).toBe(true);
  type(room,"style","Long term");
  send.click();
  expect(launch).toHaveBeenCalledWith("kenMeet",{target:"ken",model:"chosen",limit:3,
    question:[label("title"),label("market")+" · Singapore",label("assets")+" · ETF",label("style")+" · Long term",label("risk")+" · 2%"].join("\n")});
});
it("submits the reviewed text for an explicit model, with no hidden cross-company defaults",async()=>{
  setGoalLabels({en,vi:vn});
  const request=vi.fn(),profile={locale:"en",goal:"Plan",audience:"Analysts",product:"Research",consent:true};
  const start=id=>goalView({id,profile,revision:1},{node,t:companyText("en"),request,locale:"en",
    api:async()=>({json:async()=>[{id:"chosen",available:true}]})});
  const panel=start("A");
  document.body.append(panel);
  try{
    const select=panel.querySelector(":scope > label select");
    await vi.waitFor(()=>expect(select.options.length).toBe(2));
    select.value="chosen";
    select.dispatchEvent(new Event("input",{bubbles:true}));
    toggle(panel).click();
    type(panel,"market","Taiwan");
    const action=[...panel.querySelectorAll("button")].find(b=>b.textContent===t("kenGoal.auto"));
    type(panel,"goal","📈".repeat(200));
    expect(action.disabled).toBe(true);
    type(panel,"goal","Retirement");
    action.click();
    expect(request).toHaveBeenCalledWith("kenPlan",expect.objectContaining({model:"chosen",autoTeam:true,
      goal:["Plan",label("title"),label("market")+" · Taiwan",label("goal")+" · Retirement"].join("\n")}));
    const other=start("B");
    expect(toggle(other).checked).toBe(false);
    expect(other.querySelector('[data-invest="market"]').value).toBe("");
  } finally {panel.remove();}
});
it("recognizes every shipping form in both clients and keeps unrelated company work unchanged",()=>{
  const ios=JSON.parse(readFileSync("ios/App/Localizable.xcstrings","utf8")).strings;
  const keys=Object.keys(en).filter(k=>k.startsWith("kenGoal.invest."));
  for(const {id,ios:code} of registry.filter(row=>row.shipping)){
    const catalog=JSON.parse(readFileSync("src/locales/"+id+".json","utf8"));
    for(const key of keys){
      expect(ios[key].localizations[code].stringUnit.value).toBe(catalog[key]);
      expect(translations[id][key.slice("kenGoal.invest.".length)]).toBe(catalog[key]);
    }
    const form="Plan\n"+catalog["kenGoal.invest.title"];
    expect(marketGuidance(form)).toContain("editable paper plan");
    expect(marketGuidance("Update",false,form)).toContain("risk/loss");
  }
  for(const input of ["I want to invest","ETF portfolio","đầu tư cổ phiếu"])expect(marketGuidance(input)).toContain("market-neutral");
  for(const input of ["Buy stock for my shop","Invest in training staff","Market my fruit shop"])expect(marketGuidance(input)).not.toContain("paper plan");
  expect(marketGuidance("? Shop | Area | proof",true)).toContain("qualifying business names");
});
it("recognizes ordinary trading questions without mistaking business inventory for investments",()=>{
  for(const input of [
    "đầu tư crypto, cập nhật ví sàn", "Mua BTC theo giá thị trường", "Đầu tư tiền mã hoá",
    "Giao dịch tiền điện tử", "Bán ETH", "Tài khoản chứng khoán",
    "I want to invest in Bitcoin", "compare crypto exchanges", "Follow BTC/USD",
    "Trade stocks", "Research US stocks", "Compare stock prices", "Stocks", "Buy shares of ABC",
  ]){
    expect(marketGuidance(input),input).toContain("official broker");
    expect(marketGuidance("Follow up",false,input),input).toContain("official broker");
  }
  for(const input of [
    "The grocery store stocks fruit", "Show warehouse stocks", "Check our stocks of paper",
    "We want to invest in training", "Buy stock for my shop", "Review the crypto library",
    "the shop sells food", "Mua máy tính", "Sản xuất video quảng cáo",
  ])expect(marketGuidance(input),input).not.toContain("official broker");
});
it("recognizes retirement plans inside full requests without matching investments in training",()=>{
  for(const text of ["I want to invest for retirement","Help me start investing for retirement",
    "We want to invest our savings","I want to invest. What should I consider?"]){
    expect(marketGuidance(text),text).toContain("editable paper plan");
  }
  for(const text of ["I want to invest in staff training","Help me start investing in better equipment"])
    expect(marketGuidance(text),text).not.toContain("editable paper plan");
});
it("keeps merchandise prices and warehouse stock separate from portfolio questions",()=>{
  for(const text of ["Track stocks in my warehouse","Compare stock prices from our wholesale suppliers",
    "Compare stock prices for the grocery store","Track stocks of bananas","Track stocks across warehouses"])
    expect(marketGuidance(text),text).not.toContain("official broker");
  expect(marketGuidance("My shop wants to track US stocks and ETFs")).toContain("official broker");
  const history=["I want to invest for retirement","Track stocks in my warehouse"];
  expect(marketGuidance("Compare costs",false,history)).not.toContain("official broker");
  expect(marketGuidance("Which provider?",false,[...history,"Trade stocks"])).toContain("official broker");
});
it("round-trips the full registry without enabling unshipped app languages",()=>{
  expect(Object.keys(translations).sort()).toEqual(registry.map(row=>row.id).sort());
  const fields=["market","goal","assets","style","risk"];
  for(const {id} of registry){
    const row=translations[id];
    expect(Object.keys(row)).toEqual(Object.keys(translations.en));
    expect(Object.values(row).every(v=>typeof v==="string"&&v.trim().length>0&&!v.includes("\n"))).toBe(true);
    const view=node("div");
    const panel=investmentPanel(view,{node,t,locale:id,onChange:()=>{}});
    toggle(view).click();
    const answers=Object.fromEntries(fields.map((key,i)=>[key,["東京","8 năm","ETF","long · term","≤ 3%"][i]]));
    for(const key of fields)type(view,key,answers[key]);
    const message=panel.compose("Plan");
    expect(message.length).toBeLessThanOrEqual(400);
    expect(view.textContent).toContain(row.title);
    expect(marketGuidance(message)).toContain("editable paper plan");
    expect(previousAnswers(message)).toEqual(answers);
    const job={id:"task",autoTeam:true,team:{},roles:[],status:"review",model:"A",limit:2};
    const follow=question=>openTurn(job,{question,model:"A",target:"ken",objective:"task",limit:3});
    expect(follow(message).room[0].question).toBe(message);
  }
});
it("still rejects directional overrides, isolated join controls and overlong follow-ups",()=>{
  const job={id:"task",autoTeam:true,team:{},roles:[],status:"review",model:"A",limit:2};
  for(const question of ["a\u202eb","a\u200c","a\u200bb","a\u0000b","x".repeat(401)]) {
    expect(()=>openTurn(job,{question,model:"A",target:"ken",objective:"task",limit:3})).toThrow();
  }
});
it.each([true,false])("uses the same brief before skill launch or installation (local %s)",async automatic=>{
  const box=node("div"),launch=vi.fn(),scope={id:"A",revision:2};
  const task=["Paper",label("title"),label("market")+" · Japan",label("risk")+" · no debt"].join("\n");
  let text=task;
  const api=vi.fn(async(_,req)=>({json:async()=>req.action==="kenSkillInstall"?{id:"A",revision:3}:
    [{name:"Analysis",excerpt:"Notes",digest:"hash",warnings:[],ticket:"install",automatic}]}));
  const actions=new Map();
  const button=(label,action,parent)=>{const el=node("button",label);parent.append(el);actions.set(label,action);return el;};
  document.body.append(box);
  try {
    const request=async(action,fields,render)=>render(await (await api("opc",{...fields,action})).json());
    skillPanel({box,button,brief:()=>text,scope,launch,node,t:k=>k,selected:()=>"picked",api,request,data:{}});
    await actions.get("kenGoal.findLocal")();
    expect(api).toHaveBeenCalledWith("opc",{...scope,action:"kenSkillFind",term:task,share:false});
    const start=actions.get(automatic?"kenGoal.useSkill":"kenGoal.installSkill");
    text="X".repeat(401);
    await start();
    expect(api).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
    text=task;
    await start();
    expect(launch).toHaveBeenCalledWith("kenPlan",{goal:task,autoTeam:true,model:"picked",skill:"hash",...(automatic?{}:{revision:3})});
    expect(api.mock.calls.every(([,req])=>!req.share)).toBe(true);
  }finally{box.remove();}
});

it("only suggests tools for the investment task and opens them by explicit choice",async()=>{
  const run=vi.fn(async()=>({opened:true}));
  vi.stubGlobal("company",{run});
  try {
    const view=node("div");
    const widget=investmentPanel(view,{node,t,locale:"vi",onChange:()=>{}});
    toggle(view).click();
    type(view,"market","Private broker");
    const box=view.querySelector("details");
    expect(box.open).toBe(false);
    expect(box.textContent).toContain(translations.vi.access);
    expect(run).not.toHaveBeenCalled();
    box.open=true;
    view.querySelector('[data-connection="mcp"]').click();
    expect(run.mock.calls).toEqual([[{action:"investmentTools",section:"mcp"}]]);
    expect(widget.compose("Research")).not.toContain(translations.vi.connect);
    expect(marketGuidance(widget.compose("Research"))).toContain("never authorizes real orders");
    expect(marketGuidance("Stock levels for the fruit shop")).not.toContain("MCP");
  } finally {vi.unstubAllGlobals();}
});
