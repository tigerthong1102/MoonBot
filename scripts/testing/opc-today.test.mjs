import {Window} from "happy-dom";
import {afterEach,expect,it,vi} from "vitest";
import {companyText} from "../../apps/ai-pilot/opc-copy.js";
import {installCompany} from "../../apps/ai-pilot/opc-ui.js";

afterEach(()=>vi.unstubAllGlobals());

async function openCompany(locale,overrides={},access="pilot") {
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const el=id=>document.getElementById(id);
  const t=companyText(locale),calls=[];
  const now=new Date();
  const deadline=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");
  const schedule={nextAt:Date.now()+60000,time:"08:00",timeZone:"Asia/Ho_Chi_Minh"};
  const profile={name:"Studio",goal:"Two contracts",priority:"Reply to Mai",deadline,blocker:"Awaiting copy",
    question:"<b>Can you deliver?</b>",source:"Q12",updatedAt:Date.now(),...overrides.profile};
  const task={status:"review",modelCalls:0,providerCostMicros:0};
  const data={id:"one",revision:3,history:[],schedule,tasks:[
    {...task,kind:"brief",output:"First"},{...task,kind:"marketing",output:"Second"},
    {...task,kind:"week",status:"accepted",output:"Done"},
  ],...overrides,profile};
  const api=async (_path,body)=>{
    calls.push(body.action);
    return Response.json(body.action==="list"?{companies:[{id:data.id,name:profile.name}]}:data);
  };
  const panel=el("opc");
  const reset=installCompany({el,api,locale,owner:()=>"alice"});
  reset(access);
  panel.open=true;
  panel.ontoggle();
  await vi.waitFor(()=>expect(panel.querySelector("button")?.textContent).toBe(profile.name));
  panel.querySelector("button").click();
  await vi.waitFor(()=>expect(panel.querySelector("h3")?.textContent).toBe(profile.name));
  return {t,calls,panel,reset,box:panel.querySelector("[data-today]")};
}

it.each(["vi","en"])("opens the selected pending draft without making a decision in %s",async locale=>{
  const {t,box,calls,panel,reset}=await openCompany(locale);
  for (const text of [t("dueToday"),"Reply to Mai","Awaiting copy",t("openReview")+" · 2",t("next"),"08:00 Asia/Ho_Chi_Minh",t("costs"),"Q12",t("opc_input_required")])
    expect(box.textContent).toContain(text);
  expect(box.querySelector("b")).toBeNull();
  expect(box.querySelector("details").open).toBe(false);
  const links=box.querySelectorAll("button");
  expect(links).toHaveLength(2);
  expect(links[1].textContent).toContain(t("marketing"));
  const target=panel.querySelectorAll("pre")[1].parentElement;
  expect(target.open).toBe(false);
  links[1].click();
  expect(target.open).toBe(true);
  expect(target.querySelector("pre").textContent).toBe("Second");
  expect(calls).toEqual(["list","read"]);
  reset();
  expect(panel.textContent).not.toContain("Reply to Mai");
});

it("separates a suspended schedule from future work and an unknown cost from zero",async()=>{
  const {box,t,calls}=await openCompany("en",{paused:true,stale:true,profile:{deadline:"2020-01-01"},
    tasks:[{kind:"future",status:"review"},{kind:"brief",status:"review",output:"Legacy"}]},"export");
  for (const key of ["pastDue","paused","stale","unknownCosts","inactiveCheck","viewDrafts"])expect(box.textContent).toContain(t(key));
  for (const key of ["next","costs","opc_input_required"])expect(box.textContent).not.toContain(t(key));
  expect(box.querySelectorAll("button")).toHaveLength(1);
  expect(calls).toEqual(["list","read"]);
});

it("omits the company summary after revocation",async()=>{
  const {box,panel}=await openCompany("vi",{paused:true,profile:{revoked:true},tasks:[],schedule:undefined});
  expect(box).toBeNull();
  expect(panel.textContent).not.toContain("Reply to Mai");
});

it.each([true,false])("keeps stale drafts readable and guides source checks when paused=%s",async paused=>{
  const {panel,calls,t}=await openCompany("vi",{stale:true,paused,...(!paused && {
    remaining:["sales"],plan:{kinds:["sales"],id:"plan"},
  })});
  const buttons=Array.from(panel.querySelectorAll("button"));
  const find=key=>buttons.find(button=>button.textContent===t(key));
  expect(find("accept")).toBeUndefined();
  expect(find("reject")).toBeTruthy();
  if (paused) {
    expect(panel.textContent).toContain(t("resumeFirst"));
    expect(find("verify")).toBeUndefined();
  } else {
    const check=find("verify").closest("details");
    expect(check.open).toBe(false);
    find("opc_stale").click();
    expect(check.open).toBe(true);
    expect(check.textContent).toContain(t("resetPlan"));
  }
  expect(calls).toEqual(["list","read"]);
});

it("distinguishes a missed daily check from a background run",async()=>{
  const {box,t,calls,panel}=await openCompany("en",{tasks:[],schedule:{time:"08:00",timeZone:"UTC",nextAt:1}});
  expect(box.textContent).toContain(t("checkDue"));
  expect(box.textContent).toContain(t("noDrafts"));
  expect(box.textContent).not.toContain(t("next"));
  expect(calls).toEqual(["list","read"]);
  const check=[...panel.querySelectorAll("button")].find(button=>button.textContent===t("reviewDue"));
  check.click();
  await vi.waitFor(()=>expect(calls).toEqual(["list","read","visit"]));
});

it.each(["vi","en"])("distinguishes the metered plan from the free daily brief in %s",async locale=>{
  const {t,box,panel,calls}=await openCompany(locale,{tasks:[
    {id:"k",kind:"ken",ken:true,model:"approved-model",output:"Paid draft",status:"review",modelCalls:1,providerCostMicros:4},
    {id:"b",kind:"brief",output:"Free brief",status:"review",modelCalls:0,providerCostMicros:0},
  ]});
  const links=box.querySelectorAll("button");
  expect(links).toHaveLength(2);
  expect(links[0].textContent).toContain("Ken");
  expect(links[1].textContent).toContain(t("brief"));
  expect(box.textContent).not.toContain(t("costs"));
  expect(box.textContent).not.toContain(t("unknownCosts"));
  expect(box.textContent).toContain(locale==="vi"?"USD 0,000004":"USD 0.000004");
  expect(panel.textContent).toContain("approved-model");
  expect(panel.textContent).toContain("Free brief");
  expect(calls).toEqual(["list","read"]);
});
