import {expect,it} from "vitest";
import {reconcileCash} from "../../apps/ai-pilot/opc-cash.js";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";

const sheet = [
  "2024-02,USD,-0.10,0.05",
  "2024-02-29,R1,in,0.30",
  "2024-02-01,R2,ai,0.01",
  "2024-02-10,R3,cloud,0.02",
  "2024-02-11,R4,out,0.03",
  "2024-02-14,R5,subscription,0.09",
].join("\n");

it("reconciles a leap month using exact minor units and localized labels",()=>{
  const {text} = reconcileCash(sheet,"en");
  for (const expected of ["Opening · -0.10","Cash in · 0.30","Cash out · 0.15","Net cash flow · 0.15",
    "Closing · 0.05","AI · 0.01","Cloud · 0.02","subscriptions · 0.09"]) expect(text).toContain(expected+" USD");
  expect(reconcileCash(sheet.replaceAll(",","\t").replaceAll("\n","\r\n")+"\r\n","vi").text)
    .toContain("Cuối kỳ · 0,05 USD");
  expect(reconcileCash(sheet.replace("USD","EUR"),"en").text).toContain("0.05 EUR");
  const big = "2024-02,USD,999999999999999.08,999999999999999.09\n2024-02-02,A,in,0.01";
  expect(reconcileCash(big,"en").text).toContain("999,999,999,999,999.09 USD");
  expect(reconcileCash(sheet.replace("0.05","0.06"),"en")).toEqual({error:"opc_cash_difference",delta:"-0.01 USD"});
});

it("rejects duplicate references, impossible dates, ambiguous units and unbounded inputs",()=>{
  for (const bad of [null,{},42,"",sheet.repeat(500),sheet.replace("USD","VND"),sheet.replace("USD","CAD"),
    sheet.replace("R2","r1"),sheet.replace("R2","=SUM(A1)"),sheet.replace("02-29","02-30"),
    sheet.replace("02-01","03-01"),sheet.replace("ai","other"),sheet.replace("0.01","0.010"),
    sheet.replace("0.30","3e-1"),sheet.replace("0.02","-0.02"),sheet.replace("R4",""),sheet+"\n\n",
    "2024-02,VND,0,251\n"+Array.from({length:251},(_,i)=>"2024-02-01,"+i+",in,1").join("\n")])
    expect(reconcileCash(bad,"en").error).toBe("opc_cash_invalid");
});

it("binds the sheet to the reviewed company revision, with no inference or customer disclosure",async()=>{
  const f = await startMobileFixture();
  try {
    const account="alice";
    f.settings.opcOwners=[account];
    const cookie=await f.login(account);
    const call=(action,data)=>f.call("/opc",cookie,{account,action,...data});
    const profile={name:"Test",goal:"Review",version:1,approved:true,locale:"en",stage:"existing",
      template:"agency",product:"Trial",customer:"A",consent:true,question:"Price?",audience:"Retail",source:"Offers"};
    expect((await call("create",{version:0,profile:{...profile,cashSource:"Q1 statement",cash:sheet.replace("0.05","0.06")}})).status).toBe(400);
    const {id}=await (await call("create",{version:0,profile:{...profile,cashSource:"Q1 statement",cash:sheet}})).json();
    const report=await (await call("draft",{id,revision:1,kind:"cash"})).json();
    expect(report.tasks[0]).toMatchObject({kind:"cash",status:"review",providerCostMicros:0});
    expect(report.tasks[0].output).toContain("Closing · 0.05 USD");
    expect(report.tasks[0].output).toContain("Q1 statement");
    const sales=await (await call("draft",{id,revision:2,kind:"sales"})).json();
    expect(sales.tasks[0].output).not.toContain("USD");
    expect(sales.tasks[0].output).not.toContain("Q1 statement");
    expect((await call("replace",{id,revision:3,profile,clearTasks:true})).status).toBe(400);
    const replaced=await (await call("replace",{id,revision:3,profile:{...profile,cash:""},clearTasks:true})).json();
    expect(replaced.tasks).toEqual([]);
    expect(replaced.profile.cash).toBeUndefined();
    expect(replaced.history[0].cash).toBe(sheet);
    const final=await (await call("revoke",{id,revision:4,confirm:id})).json();
    expect(final.history).toEqual([]);
    expect(JSON.stringify(final)).not.toContain("USD");
    expect(f.generations).toEqual([]);
  }finally{await f.close()}
});

it("rejects an oversized paste in full even when a clipped prefix would balance",()=>{
  let prefix="2024-02,USD,0,0";
  for (let i=0;i<248;i++) {
    const id=String(i).padEnd(64,"x");
    const line="2024-02-01,"+id+","+(i%2?"out":"in")+",100000000000000.00";
    prefix+="\n"+line;
  }
  let excess=prefix.length-24000;
  prefix=prefix.replace(/x+/g,run=>{
    const remove=Math.min(run.length-1,excess);
    excess-=remove;
    return run.slice(remove);
  });
  expect(prefix.length).toBe(24000);
  expect(reconcileCash(prefix,"en").text).toContain("248 transactions");
  const full=prefix+"\n2024-02-01,A,in,1000\n2024-02-02,B,out,1000";
  expect(reconcileCash(full,"en").error).toBe("opc_cash_invalid");
});
