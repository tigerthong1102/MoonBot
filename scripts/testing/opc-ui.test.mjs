import languageNames from "../../shared/app-language-names.json" with {type:"json"};
import { leaveBusinessProfile } from "../../src/lib/leave-business-profile.ts";
import { Window } from "happy-dom";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { companyStore } from "../../apps/ai-pilot/opc.mjs";
import { companyProfiles } from "../../apps/ai-pilot/opc-profiles.mjs";
import { kenMemory } from "../../apps/ai-pilot/opc-memory.mjs";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { kenLabels } from "../../electron/native-text.cjs";
import { goalText, setGoalLabels } from "../../electron/opc-goal-view.js";
import registry from "../../shared/localization/registry.json" with {type:"json"};
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const el = id => document.getElementById(id);
let f;
afterEach(async () => {
  vi.unstubAllGlobals();
  await f?.close();
  f=undefined;
});

it.each(["vi","en"])("creates a reviewed company, accepts a draft and revokes its source in %s", async locale => {
  vi.stubGlobal("document",new Window().document);
  f = await startMobileFixture();
  f.settings.opcOwners = ["alice"];
  const cookie = await f.login("alice");
  const t = companyText(locale);
  const api = async (path,body) => {
    const r = await f.call("/"+path,cookie,{account:"alice",...body});
    if (!r.ok) throw Error(await r.text());
    return r;
  };
  const page = await (await f.call("?lang="+locale,null)).text();
  document.body.innerHTML = page.split("<body>")[1].split('<script type="module"')[0];
  const reset = installCompany({el,api,locale,languageNames,owner:()=>"alice"});
  expect(el("opc").hidden).toBe(true);
  reset("pilot");
  const settings = el("tools");
  expect(settings.querySelector("summary").dataset.t).toBe("settings");
  expect(el("opc").parentElement).toBe(settings);
  expect(settings.open).toBe(false);
  expect(el("opc").open).toBe(false);
  settings.open = true;
  el("opc").open = true;
  el("opc").ontoggle();
  const click = async key => {
    const control = await vi.waitFor(()=>{
      const current = Array.from(el("opc").querySelectorAll("button")).find(b=>b.textContent===t(key));
      expect(current,el("opcStatus").textContent).toBeTruthy();
      return current;
    });
    control.click();
  };
  await click("add");
  const language=el("opc").querySelector("[data-company-language]");
  expect(Array.from(language.options,o=>[o.value,o.textContent])).toEqual(Object.entries(languageNames));
  expect(language.value).toBe(locale);
  const values = ["Công ty mẫu","Tăng trưởng","<b>App</b>","SaaS","Bảng giá số 1"];
  const fields = el("opc").querySelectorAll("input[required]");
  expect(fields).toHaveLength(values.length);
  fields.forEach((field,i)=>{ field.value = values[i]; });
  const types=el("opc").querySelector('option[value="custom"]').parentElement;
  expect(types.value).toBe("unknown");
  expect(types.options.length).toBeGreaterThan(20);
  const choose=value=>{
    types.value=value;
    types.dispatchEvent(new document.defaultView.Event("change"));
  };
  choose("custom");
  const business=types.parentElement.nextElementSibling.querySelector("input");
  expect(business.required).toBe(true);
  business.value="   ";
  business.dispatchEvent(new document.defaultView.Event("input"));
  expect(business.checkValidity()).toBe(false);
  business.value="Custom <b>studio</b>";
  business.dispatchEvent(new document.defaultView.Event("input"));
  expect(business.checkValidity()).toBe(true);
  choose("realEstate");
  expect(business.disabled).toBe(true);
  if (locale === "vi") choose("custom");
  el("opc").open = false;
  el("opc").ontoggle();
  el("opc").open = true;
  el("opc").ontoggle();
  expect(el("opc").querySelector("input").value).toBe(values[0]);
  const optional = el("opc").querySelectorAll("form details input");
  const [customer,question,quote,consent] = ["customer","question","quote","consent"].map(key =>
    Array.from(optional).find(input=>input.parentElement.textContent===t(key)));
  customer.value = "Mai";
  customer.dispatchEvent(new document.defaultView.Event("input"));
  question.value = "Offer for Mai";
  quote.value = "Private quote";
  consent.checked = true;
  customer.value = "An";
  customer.dispatchEvent(new document.defaultView.Event("input"));
  expect([question.value,quote.value,consent.checked]).toEqual(["","",false]);
  question.value = "Trial?";
  const sheet = el("opc").querySelector("textarea");
  expect(sheet.hasAttribute("maxlength")).toBe(false);
  Array.from(optional).find(input=>input.parentElement.textContent===t("cashSource")).value = "Statement";
  sheet.value = "2026-01,VND,100000,130001\n2026-01-02,A1,in,50000\n2026-01-03,A2,ai,20000";
  await click("preview");
  expect(el("opc").textContent).toContain(t("opc_cash_difference"));
  expect(el("opc").querySelector("[data-preview]")).toBeNull();
  sheet.value = sheet.value.replace("130001","130000");
  await click("preview");
  expect(el("opc").textContent).toContain(locale === "vi" ? "Cuối kỳ · 130.000 VND" : "Closing · 130,000 VND");
  expect(el("opc").querySelector("b")).toBeNull();
  expect(f.ledger.db.prepare("SELECT count(*) AS n FROM opc_companies").get().n).toBe(0);
  await click("save");
  await click("marketing");
  const saved=JSON.parse(f.ledger.db.prepare("SELECT state FROM opc_companies").get().state).profile;
  expect(saved.template).toBe(locale==="vi"?"custom":"realEstate");
  expect(saved.businessLabel).toBe(locale==="vi"?"Custom <b>studio</b>":undefined);
  await click("accept");
  await vi.waitFor(()=>expect(el("opc").querySelector("pre")?.previousElementSibling?.textContent).toContain(t("accepted")));
  expect(el("opc").querySelector("pre").textContent).toContain("<b>App</b>");
  expect(el("opc").querySelector("b")).toBeNull();
  const panel = el("opc");
  expect(panel.textContent).toContain(t("incomplete"));
  const times = panel.querySelectorAll('input[type="number"]');
  times[0].value = "15";
  times[1].value = "9";
  panel.querySelector('form input[type="checkbox"]').click();
  await click("record");
  await vi.waitFor(()=>expect(panel.textContent).toContain(t("estimated")+" · 6"));
  expect(panel.querySelector('form input[type="checkbox"]').checked).toBe(true);
  await click("brief");
  await click("reject");
  await vi.waitFor(()=>expect(panel.textContent).toContain(t("incomplete")));
  expect(panel.textContent).not.toContain(t("estimated"));
  panel.querySelector('input[type="number"]').value = "8";
  await click("record");
  await vi.waitFor(()=>expect(panel.textContent).toContain(t("estimated")+" · -2"));
  panel.querySelector('input[type="number"]').value = "6";
  await click("record");
  await vi.waitFor(()=>expect(panel.textContent).toContain(t("estimated")+" · 0"));
  await click("edit");
  const details = Array.from(el("opc").querySelectorAll("form details input"));
  const field = key => details.find(input=>input.parentElement.textContent===t(key));
  field("customer").value = "Linh";
  field("customer").dispatchEvent(new document.defaultView.Event("input"));
  field("question").value = "Trial?";
  await click("preview");
  const save = Array.from(el("opc").querySelectorAll("button")).find(b=>b.textContent===t("save"));
  expect(save.disabled).toBe(true);
  el("opc").querySelector('input[type="checkbox"]').click();
  expect(save.disabled).toBe(false);
  await click("save");
  await vi.waitFor(()=>expect(panel.querySelector("[data-preview]")).toBeNull());
  const {companies:[company]} = await (await api("opc",{action:"list"})).json();
  const replaced = await (await api("opc",{action:"read",id:company.id})).json();
  expect(replaced.tasks).toEqual([]);
  expect(JSON.stringify(replaced)).not.toContain("measurement");
  if (locale === "vi") {
    await click("marketing");
    await click("accept");
    await vi.waitFor(()=>expect(panel.querySelector('input[type="number"]')).toBeTruthy());
    panel.open = false;
    panel.ontoggle();
    expect(el("opcContent").textContent).toBe("");
    const other = await f.login("alice");
    const {id,revision} = (await (await api("opc",{action:"list"})).json()).companies[0];
    const result = await f.call("/opc",other,{account:"alice",action:"revoke",id,revision,confirm:id});
    expect(result.status).toBe(200);
    panel.open = true;
    panel.ontoggle();
    await vi.waitFor(()=>expect(panel.querySelector("button")?.textContent).toBe(values[0]));
    panel.querySelector("button").click();
  } else {
    await click("revoke");
    await click("confirm");
  }
  await vi.waitFor(()=>expect(el("opc").textContent).toContain(t("revoked")));
  expect(el("opc").textContent).not.toContain("Bảng giá");
  reset();
  expect(el("opcContent").textContent).toBe("");
  expect(f.generations).toEqual([]);
});

it.each(["vi","en"])("discloses retained Ken drafts before saving private profile edits in %s", async locale => {
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const panel=el("opc"),t=companyText(locale);
  const profile={name:"Studio",stage:"existing",template:"agency",goal:"Test",source:"File",product:"Posters",audience:"Artists"};
  const api=async (_path,body)=>Response.json(body.action==="list"?{companies:[{id:"one",name:profile.name}]}:{
    id:"one",revision:1,profile,history:[],tasks:[],
  });
  installCompany({el,api,locale,owner:()=>"desktop",localOnly:true,privateProfile:true})("pilot");
  panel.open=true;
  panel.ontoggle();
  for (const text of [profile.name,t("edit"),t("preview")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(b=>b.textContent===text);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  }
  expect(panel.textContent).toContain(locale==="vi"?"5 mục tiêu Ken":"5 Ken goals");
  expect(panel.textContent).toContain(locale==="vi"?"bản nháp":"drafts");
  expect(panel.textContent).not.toContain(t("replace"));
});

it.each(["plan","work"])("does not send new requests after closing while awaiting %s",async waitFor=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const panel=el("opc"),t=companyText("en");
  const gate=Promise.withResolvers(),calls=[];
  const kinds=["brief","marketing","week"];
  const data={id:"one",revision:1,profile:{name:"Studio",goal:"Test",source:"File"},history:[],tasks:[]};
  const api=async (_path,body)=>{
    calls.push(body.action);
    if(body.action===waitFor)await gate.promise;
    return Response.json({list:{companies:[{id:"one",name:"Studio"}]},read:data,
      plan:{...data,remaining:kinds,workLimit:1,plan:{id:"run",kinds}},work:{kind:body.kind}}[body.action]);
  };
  const reset=installCompany({el,api,locale:"en",owner:()=>"alice"});
  reset("pilot");
  panel.open=true;
  panel.ontoggle();
  const click=async name=>{
    const b=await vi.waitFor(()=>{
      const current=Array.from(panel.querySelectorAll("button")).find(x=>x.textContent===name);
      expect(current).toBeTruthy();
      return current;
    });
    b.click();
  };
  await click("Studio");
  await click(t("startWork"));
  expect(calls).toContain("read");
  expect(calls).not.toContain("visit");
  await vi.waitFor(()=>expect(calls.at(-1)).toBe(waitFor));
  const close=panel.ontoggle;
  panel.ontoggle=null;
  panel.open=false;
  const count=calls.length;
  gate.resolve();
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(calls).toHaveLength(count);
  close();
  expect(el("opcContent").textContent).toBe("");
});

it.each(["vi","en"])("explains role inputs neutrally and retains export for older and unfamiliar work in %s",async locale=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const panel=el("opc"),t=companyText(locale);
  const api=async (_path,body)=>Response.json(body.action==="list"?{companies:[{id:"one",name:"Studio"}]}:{
    id:"one",revision:1,profile:{name:"Studio",goal:"Test",source:"File",consent:false},history:[],
    tasks:[{kind:"future",status:"review",output:"Unsupported"},{kind:"brief",status:"review",output:"Old brief"}],
  });
  installCompany({el,api,locale,owner:()=>"alice"})("pilot");
  panel.open=true;
  panel.ontoggle();
  await vi.waitFor(()=>expect(panel.querySelector("button")?.textContent).toBe("Studio"));
  panel.querySelector("button").click();
  await vi.waitFor(()=>expect(panel.textContent).toContain("Old brief"));
  for (const key of ["export","delete","unsupportedWork","consentField","cashField"])expect(panel.textContent).toContain(t(key));
  expect(panel.textContent).not.toContain(t("consent"));
  expect(panel.textContent).not.toContain(t("checkPriority"));
  expect(panel.querySelectorAll("pre")).toHaveLength(1);
});

it("provides localized desktop confirmation actions for every shipping language",()=>{
  for (const {id} of registry.filter(r=>r.shipping)) {
    const labels=kenLabels(id)[id];
    for (const name of ["delete","revoke","cancel"]) expect(labels["kenGoal.company."+name]?.trim()).toBeTruthy();
  }
});

it.each(["revoke", "delete"])("names the desktop %s action and restores focus on cancellation", async action => {
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const panel=el("opc"),writes=[];
  const api=async (_,body)=>{
    if(body.action==="list") return Response.json({companies:[{id:"one",name:"Studio"}]});
    if(body.action!=="read") writes.push(body);
    return Response.json({id:"one",revision:1,profile:{name:"Studio",goal:"Test",source:"File",consent:false},tasks:[],history:[]});
  };
  setGoalLabels(kenLabels("fr"));
  const label=key=>goalText("fr","kenGoal.company."+key);
  installCompany({el,api,locale:"fr",owner:()=>"desktop",localOnly:true,privateProfile:true,goalText})("pilot");
  panel.open=true;
  panel.ontoggle();
  const button=text=>[...panel.querySelectorAll("button")].find(b=>b.textContent===text);
  await vi.waitFor(()=>expect(button("Studio")).toBeDefined());
  button("Studio").click();
  await vi.waitFor(()=>expect(button(label(action))).toBeDefined());
  button(label(action)).click();
  expect(panel.textContent).not.toContain(label("confirm"));
  expect(document.activeElement===button("Annuler")).toBe(true);
  const confirm=button(label(action));
  expect(el(confirm.getAttribute("aria-describedby")).textContent).toContain("Studio · "+label(action));
  confirm.focus();
  confirm.dispatchEvent(new document.defaultView.KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
  expect(document.activeElement===button(label(action))).toBe(true);
  button(label(action)).click();
  button("Annuler").click();
  expect(document.activeElement===button(label(action))).toBe(true);
  expect(writes).toEqual([]);
  button(label(action)).click();
  button(label(action)).click();
  expect(writes).toEqual([{action,id:"one",revision:1,confirm:"one"}]);
});

it.each(["vi","en"])("keeps creation available after twelve companies only for pilot access in %s", async locale => {
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const t=companyText(locale);
  const companies=Array.from({length:12},(_,i)=>({id:String(i),name:"Studio "+(i+1)}));
  const api=async()=>Response.json({companies,version:companies.length});
  const reset=installCompany({el,api,locale,owner:()=>"alice"});
  const open=async (access,message)=>{
    reset(access);
    el("opc").open=true;
    el("opc").ontoggle();
    await vi.waitFor(()=>expect(el("opcContent").textContent).toContain(t(message)));
    return Array.from(el("opcContent").querySelectorAll("button"),b=>b.textContent);
  };
  const names=companies.map(c=>c.name);
  expect(await open("pilot","add")).toEqual([t("add"),...names]);
  const search=el("opcContent").querySelector('input[type="search"]');
  expect(search.getAttribute("aria-label")).toBe(t("search"));
  const filter=query=>{
    search.value=query;
    search.oninput();
    return Array.from(el("opcContent").querySelectorAll("button"),b=>b.textContent);
  };
  expect(filter("  sTUDio 12 ")).toEqual([t("add"),names.at(-1)]);
  expect(filter("No match")).toEqual([t("add")]);
  expect(el("opcContent").querySelector("output").textContent).toBe("0 / 12");
  expect(filter("")).toEqual([t("add"),...names]);
  el("opcContent").querySelector("button").click();
  expect(el("opcContent").querySelector("form[data-setup]")).not.toBeNull();
  expect(await open("export","limited")).toEqual(names);
  expect(el("opcContent").querySelector("form[data-setup]")).toBeNull();
});

it.each([
  ["vi",1,4,"0,000004"],
  ["en",2,10001,"0.010001"],
  ["vi",0,0,"0,00"],
  ["en",1,null,null],
  ["en",0,4,null],
])("shows only complete earlier fees in %s with %s calls and %s micro USD", async(locale,modelCalls,providerCostMicros,amount)=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const pastOutcomes={total:2,accepted:1,rejected:1,abandoned:0,savedMinutes:null,modelCalls,providerCostMicros};
  const data={id:"one",revision:5,profile:{name:"Studio",goal:"Test",source:"File"},history:[],tasks:[],pastOutcomes};
  const api=async (_path,body)=>Response.json(body.action==="list"?{companies:[{id:"one",name:"Studio"}]}:data);
  const reset=installCompany({el,api,locale,owner:()=>"alice"});
  reset("pilot");
  const panel=el("opc");
  panel.open=true;
  panel.ontoggle();
  const studio=await vi.waitFor(()=>{
    const button=Array.from(panel.querySelectorAll("button")).find(x=>x.textContent==="Studio");
    expect(button).toBeTruthy();
    return button;
  });
  studio.click();
  const t=companyText(locale);
  await vi.waitFor(()=>expect(panel.textContent).toContain(t("archived")));
  const earlier=[...panel.querySelectorAll("details")].find(item=>item.querySelector("summary")?.textContent.includes(t("archived")));
  if(amount===null) {
    expect(earlier.textContent).toContain(t("unknownCosts"));
    expect(earlier.textContent).not.toContain("USD");
  } else {
    expect(earlier.textContent).toContain(t("earlierCalls")+" · "+modelCalls);
    expect(earlier.textContent).toContain("USD "+amount);
  }
});

it.each([["en","."],["vi",","],["en",".",true],["vi",",",true]])(
  "shows each Ken fee independently of the total in %s (%s, result %s)",async(locale,separator,reported)=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const t=companyText(locale);
  const tasks=[4,6].map((cost,i)=>({id:String(i),kind:"ken",ken:true,model:"chosen",question:"Question "+i,
    output:"Answer "+i,status:"review",modelCalls:1,providerCostMicros:cost}));
  if (reported) {
    tasks[0].outcomeFrom=tasks[1].id;
    tasks[1].status="accepted";
    tasks[1].outcome="Phone layout unreadable.";
  }
  const data={id:"one",revision:5,profile:{name:"Studio",goal:"Test",source:"File"},history:[],tasks};
  const api=async (_path,body)=>Response.json(body.action==="list"?{companies:[{id:"one",name:"Studio"}]}:data);
  installCompany({el,api,locale,owner:()=>"alice"})("pilot");
  el("opc").open=true;
  el("opc").ontoggle();
  const button=await vi.waitFor(()=>{
    const match=Array.from(el("opc").querySelectorAll("button")).find(x=>x.textContent==="Studio");
    expect(match).toBeTruthy();
    return match;
  });
  button.click();
  await vi.waitFor(()=>expect(el("opcContent").textContent).toContain("USD 0"+separator+"00001"));
  for (const [i,cost] of [4,6].entries()) {
    const draft=Array.from(el("opcContent").querySelectorAll("pre")).find(n=>n.textContent==="Answer "+i).parentElement;
    const title=t("ken")+" · #"+(2-i);
    expect(draft.querySelector("summary").textContent).toContain(title);
    if (i===0 || !reported) expect(el("opcContent").querySelector("[data-today]").textContent).toContain(t("viewDraft")+" · "+title);
    expect(draft.textContent).toContain("Question "+i);
    expect(draft.textContent).toContain(t("draftFee")+" · USD 0"+separator+"00000"+cost);
  }
  if (!reported) return;
  const [current,prior]=Array.from(el("opcContent").querySelectorAll("pre"),p=>p.parentElement);
  expect(prior.textContent).toContain(t("ownerReport"));
  expect(prior.textContent).toContain(tasks[1].outcome);
  expect(current.textContent).toContain(t("usedReport"));
  expect(current.textContent).toContain(tasks[1].outcome);
});

it("exports the complete company after expiry while keeping ordinary reads and work restricted",async()=>{
  f=await startMobileFixture();
  f.settings.opcOwners=["alice"];
  f.settings.businessProfiles="verified-owners";
  const cookie=await f.login("alice");
  const post=body=>f.call("/opc",cookie,{account:"alice",historyGeneration:0,...body});
  const run=async body=>{
    const response=await post(body);
    expect(response.status,body.action).toBe(200);
    return response.json();
  };
  const profile={version:1,approved:true,locale:"en",stage:"existing",template:"agency",name:"Studio",
    goal:"Plan",product:"Design",audience:"Shops",source:"Brief",consent:false};
  const {id}=await run({action:"create",version:0,profile});
  const prior=await run({action:"draft",id,revision:1,kind:"brief"});
  const edited=await run({action:"replace",id,revision:prior.revision,clearTasks:true,profile:{...profile,goal:"Launch"}});
  const draft=await run({action:"draft",id,revision:edited.revision,kind:"marketing"});
  await run({action:"schedule",id,revision:draft.revision,confirm:id,time:"09:00",timeZone:"UTC"});
  const registration={legalName:"Private Studio",number:"Secret",authority:"",issuedOn:""};
  await run({action:"registrationSave",id,revision:0,registration});
  const full=await run({action:"read",id});
  expect(full).toMatchObject({history:[{goal:"Plan"}],tasks:[{kind:"marketing"}],schedule:{time:"09:00"},pastOutcomes:{total:1}});
  expect(await run({action:"export",id})).toEqual(full);
  f.settings.opcOwners=[];
  for (const canRestore of [true,false]) {
    f.settings.commercial={usage:()=>({active:false,canRestore})};
    const limited=await run({action:"read",id});
    expect(limited).toMatchObject({profilesOnly:true,tasks:[]});
    expect(limited).not.toHaveProperty("schedule");
    expect(limited).not.toHaveProperty("pastOutcomes");
    const exported=await run({action:"export",id});
    expect(exported).toEqual(full);
    expect(JSON.stringify(exported)).not.toContain("Private Studio");
    expect((await post({action:"draft",id,revision:full.revision,kind:"week"})).status).toBe(403);
  }
  expect((await post({action:"export",id,account:"bob"})).status).toBe(409);
  expect((await post({action:"export",id,historyGeneration:1})).status).toBe(409);
  expect((await f.call("/opc",cookie,{action:"export",id,account:"alice"})).status).toBe(409);
  expect((await post({action:"export",id,kind:"week"})).status).toBe(400);
  const other=await f.login("bob");
  expect((await f.call("/opc",other,{action:"export",id,account:"bob",historyGeneration:0})).status).toBe(404);
  expect(f.generations).toHaveLength(0);
});

it("disambiguates company names and clears private fields on loss of access or change of account", async()=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const panel=el("opc"),t=companyText("en"),id="12345678a-first";
  const companies=[{name:"Studio",id},{name:"STUDIO",id:"12345678b-second"}];
  let owner="alice",denied=false;
  const api=vi.fn(async (_path,body)=>{
    if (denied) throw Object.assign(Error(),{status:403,code:"opc_disabled"});
    if (body.action==="list") return Response.json({companies});
    expect(body.id).toBe(id);
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Studio",goal:"Test",source:"File"},history:[],tasks:[],registrationAvailable:true});
    if (body.action==="registrationRead") return Response.json({id,revision:2,registration:{legalName:"Studio",number:"TEST-ONLY",authority:"",issuedOn:""}});
    throw Error("unexpected request");
  });
  const reset=installCompany({el,api,locale:"en",owner:()=>owner});
  const click=async name=>{
    const control=await vi.waitFor(()=>{
      const button=Array.from(panel.querySelectorAll("button")).find(x=>x.textContent===name);
      expect(button,el("opcStatus").textContent).toBeTruthy();
      return button;
    });
    control.click();
  };
  reset("pilot");
  const open=async()=>{
    el("tools").open=true;
    panel.open=true;
    panel.ontoggle();
    await click("Studio · 12345678a");
    await click(t("registration"));
    await vi.waitFor(()=>expect(panel.querySelector('[name="number"]')?.value).toBe("TEST-ONLY"));
  };
  await open();
  const remove=[...panel.querySelectorAll("button")].find(b=>b.textContent===t("registrationClear"));
  remove.focus();
  remove.click();
  expect(document.activeElement.textContent).toBe(t("cancel"));
  document.activeElement.click();
  expect(document.activeElement).toBe(remove);
  el("tools").open=false;
  el("tools").dispatchEvent(new document.defaultView.Event("toggle"));
  expect(panel.querySelector("input")).toBeNull();
  await open();
  denied=true;
  await click(t("registrationSave"));
  await vi.waitFor(()=>expect(panel.querySelector("input")).toBeNull());
  expect(api.mock.calls.at(-1)[1]).toMatchObject({action:"registrationSave",id,revision:2});
  denied=false;
  panel.open=false;
  panel.ontoggle();
  await open();
  owner="bob";
  reset("pilot");
  expect(panel.open).toBe(false);
  expect(panel.querySelector("input")).toBeNull();
});

it.each(["unsaved","committed","conflict"])("reconciles a lost registration receipt by reading once, %s",async outcome=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const panel=el("opc"), t=companyText("en"), id="acme";
  let writes=0;
  const api=vi.fn(async (_path,body)=>{
    if(body.action==="list") return Response.json({companies:[{name:"Acme",id}]});
    if(body.action==="read") return Response.json({id,revision:1,profile:{name:"Acme"},registrationAvailable:true,remaining:["brief"],tasks:[{status:"review"}],history:[]});
    if(body.action==="registrationRead") {
      const updated=writes>0 && outcome!=="unsaved";
      const legalName=updated ? outcome==="committed" ? "Draft" : "Elsewhere" : "Original";
      return Response.json({id,revision:updated?3:2,registration:{legalName,number:"",authority:"",issuedOn:""}});
    }
    if(body.action==="registrationSave") {
      writes++;
      throw Object.assign(Error(),{status:503,code:"opc_unavailable"});
    }
    throw Error();
  });
  const setup=installCompany({el,api,locale:"en",owner:()=>"alice",profilesOnly:true});
  setup("pilot");
  panel.open=true;
  panel.ontoggle();
  const press=async selector=>{
    await vi.waitFor(()=>expect(panel.querySelector(selector)).toBeTruthy());
    panel.querySelector(selector).click();
  };
  await press("#opcContent button");
  await press("[data-registration-open]");
  await vi.waitFor(()=>expect(panel.querySelector('[name="legalName"]')?.value).toBe("Original"));
  const field=()=>panel.querySelector('[name="legalName"]');
  vi.stubGlobal("CustomEvent",document.defaultView.CustomEvent);
  const exit=vi.fn();
  leaveBusinessProfile(panel,exit);
  expect(exit).toHaveBeenCalledTimes(1);
  exit.mockClear();
  field().value="Draft";
  leaveBusinessProfile(panel,exit);
  await press("[data-discard] button:first-child");
  expect(exit).not.toHaveBeenCalled();
  expect(field().value).toBe("Draft");
  await press("button[type=submit]");
  await vi.waitFor(()=>expect(field().readOnly).toBe(true));
  expect(field().value).toBe("Draft");
  await press("#opcStatus button");
  await vi.waitFor(()=>expect(el("opcStatus").textContent).toBe(""));
  if (outcome==="conflict") {
    expect(panel.querySelector("[data-registration-saved] bdi").textContent).toBe("Elsewhere");
    expect(field().closest("label").textContent).toContain(t("registrationDraft"));
  }
  expect(field().value).toBe("Draft");
  expect(field().readOnly).toBe(outcome==="conflict");
  leaveBusinessProfile(panel,exit);
  if(outcome!=="committed"){
    expect(exit).not.toHaveBeenCalled();
    await press("[data-discard] button:last-child");
  }
  expect(exit).toHaveBeenCalledTimes(1);
  expect(writes).toBe(1);
  expect(api.mock.calls.map(([,body])=>body.action)).toEqual(["list","read","registrationRead","registrationSave","registrationRead",
    ...(outcome==="conflict" ? [] : ["read"])]);
});

it("keeps literal company names distinct from generated labels regardless of list order",async()=>{
  const {companySuffixes}=await import("../../apps/ai-pilot/opc-copy.js");
  const records=[{id:"aaaaaaaab",name:"Ken"},{id:"bbbbbbbbc",name:"Ｋｅｎ"},{id:"third",name:"Ken · aaaaaaaa"}];
  const labels=companySuffixes(records);
  expect(labels).toEqual(new Map([["aaaaaaaab","aaaaaaaab"],["bbbbbbbbc","bbbbbbbb"]]));
  expect(companySuffixes(records.reverse())).toEqual(labels);
});

it.each(["registration","rename","create","replace"])("keeps the %s draft until the user agrees to reload after an error",async action=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const tools=el("tools");
  tools.getBoundingClientRect=()=>({top:80});
  el("opcStatus").getBoundingClientRect=()=>({top:80+300-tools.scrollTop});
  el("opcContent").getBoundingClientRect=()=>({top:80+350-tools.scrollTop});
  const panel=el("opc"),t=companyText("en"),id="company",pilot=action==="replace";
  const api=vi.fn(async(_,body)=>{
    if (body.action==="list") return Response.json({version:1,companies:[{name:"Studio",id}]});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Studio"},registrationAvailable:true,
      profilesOnly:!pilot,renameAvailable:true,editAvailable:true,history:[],tasks:[]});
    if (body.action==="registrationRead") return Response.json({id,revision:0,registration:null});
    if (body.action==="rename") throw Object.assign(Error(),{status:409,code:"opc_locked"});
    if (pilot && body.action==="replace") throw Object.assign(Error(),{status:409,code:"opc_changed"});
    throw Object.assign(Error(),{status:action==="registration"?429:503});
  });
  installCompany({el,api,locale:"en",owner:()=>"alice",profilesOnly:!pilot})(pilot?"pilot":"profiles");
  panel.open=true;
  panel.ontoggle();
  const press=async label=>{
    const button=await vi.waitFor(()=>{
      const match=[...panel.querySelectorAll("button")].find(item=>item.textContent===label);
      expect(match).toBeDefined();
      return match;
    });
    button.click();
  };
  if(action==="create" || pilot){
    if (pilot) await press("Studio");
    await press(t(pilot?"edit":"add"));
    for (const field of panel.querySelectorAll("input[required]")) field.value="Studio draft";
    tools.scrollTop=900;
    await press(t("preview"));
    expect(tools.scrollTop).toBe(350);
    tools.scrollTop=800;
    await press(t("save"));
  } else {
    await press("Studio");
    await press(t(action));
    await vi.waitFor(()=>expect(panel.querySelector("input")).toBeTruthy());
    panel.querySelector("input").value="Studio draft";
    tools.scrollTop=700;
    panel.querySelector("button[type=submit]").click();
  }
  await vi.waitFor(()=>expect(el("opcStatus").querySelector("button")).toBeTruthy());
  expect(tools.scrollTop).toBe(300);
  const editor=panel.querySelector("[data-profile-editor]");
  panel.open=false;
  panel.ontoggle();
  panel.open=true;
  panel.ontoggle();
  await press(t("retry"));
  await press(t("cancel"));
  expect(editor.isConnected).toBe(true);
  if (action==="create" || pilot) expect(editor.textContent).toContain("Studio draft");
  else expect(panel.querySelector("input").value).toBe("Studio draft");
  expect(api.mock.calls.filter(([,body])=>body.action==="list")).toHaveLength(1);
  await press(t("retry"));
  await press(t("discard"));
  await vi.waitFor(()=>expect(editor.isConnected).toBe(false));
  expect(api.mock.calls.filter(([,body])=>body.action==="list")).toHaveLength(2);
});

it("requires a deliberate work scope and renewed approval when sharing a company source", async()=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const panel=el("opc"),t=companyText("en"),id="studio";
  const companies=[{name:"East",id,work:[{id:"east",title:"East goal"}]},
    {name:"West",id:"second",work:[{id:"west",title:"West goal"}]}];
  const saves=[];
  const api=async (_,body)=>{
    switch(body.action) {
      case "list": return Response.json({companies});
      case "read": return Response.json({id,revision:1,profile:{name:"East",goal:"Test",source:"File"},
        history:[],tasks:[],registrationAvailable:true});
      case "memoryList":
        if (saves.length) throw Object.assign(Error(),{code:"opc_changed",status:409});
        return Response.json({id,companies,items:[]});
      case "memorySave": saves.push(body.item);return Response.json({...body.item,key:crypto.randomUUID(),revision:1,workIds:["west","east"]});
      default: throw Error(body.action);
    }
  };
  const reset=installCompany({el,api,locale:"en",owner:()=>"alice"});
  reset("pilot");
  panel.open=true;
  panel.ontoggle();
  for (const name of ["East",t("memoryLibrary"),t("memoryAdd")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(x=>x.textContent===name);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  }
  const form=panel.querySelector("[data-memory-editor]");
  const input=name=>form.querySelector('[name="'+name+'"]');
  const toggle=value=>form.querySelector('input[value="'+value+'"]').click();
  input("title").value="Shared steps";
  input("noteText").value="Check the storyboard";
  input("noteText").dispatchEvent(new document.defaultView.Event("input",{bubbles:true}));
  reset("profiles");
  expect(form.isConnected).toBe(true);
  reset("pilot");
  expect(input("noteText").value).toBe("Check the storyboard");
  expect(form.isConnected).toBe(true);
  expect(input("allWork").checked).toBe(true);
  input("approved").click();
  toggle("second");
  expect(input("approved").checked).toBe(false);
  toggle("east");
  expect(input("allWork").checked).toBe(false);
  const save=form.querySelector("button[type=submit]");
  save.click();
  expect(saves).toHaveLength(0);
  toggle("east");
  save.click();
  expect(saves).toHaveLength(0);
  expect(form.textContent).toContain(t("memoryWorkHelp"));
  toggle("east");
  toggle("west");
  expect(form.textContent).not.toContain(t("memoryWorkHelp"));
  input("approved").click();
  save.click();
  await vi.waitFor(()=>expect(save.disabled).toBe(true));
  await vi.waitFor(()=>expect(el("opcStatus").textContent).toContain(t("memoryUpdated")));
  expect(saves).toEqual([expect.objectContaining({companyIds:[id,"second"],workIds:["east","west"],approved:true})]);
  form.requestSubmit();
  expect(saves).toHaveLength(1);
});

it.each(["en","vi"])("distinguishes private vault passwords from irreversible confirmations in %s",async locale=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const panel=el("opc"),t=companyText(locale),id="studio";
  const companies=[{name:"Film",id,work:[]}];
  const api=async (_,body)=>{
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Film",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList") return Response.json({id,companies,items:[{title:"License",kind:"license",
      companyIds:[id],workIds:[],approved:false,key:"source",revision:1}]});
    throw Error(body.action);
  };
  const reset=installCompany({el,api,locale,localOnly:true,privateProfile:true,owner:()=>"desktop",
    goalText:(_,key)=>key==="kenGoal.company.confirm"?"PASSWORD LABEL":undefined});
  const click=async name=>{
    const find=()=>Array.from(panel.querySelectorAll("button")).find(x=>x.textContent===name);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  };
  reset("pilot");
  panel.open=true;
  panel.ontoggle();
  await click("Film");
  await click(t("memoryLibrary"));
  await click(t("memoryRemove"));
  expect(panel.textContent).toContain(t("memoryConfirm"));
  expect(document.activeElement.textContent).toBe(t("cancel"));
  expect(panel.textContent).toContain(t("memoryRemove"));
  expect(panel.textContent).not.toContain("PASSWORD LABEL");
  await click(t("memoryBack"));
  for (const action of ["revoke","delete"]) {
    await click(t(action));
    expect(panel.textContent).toContain(t("clearScope"));
    expect(panel.textContent).toContain(t("confirm"));
    expect(panel.textContent).not.toContain("PASSWORD LABEL");
    await click(t("cancel"));
  }
});

it("keeps a busy memory draft until the local profile locks",async()=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const panel=el("opc"),t=companyText("en"),id="studio",companies=[{name:"Film",id,work:[]}];
  const errors=["opc_busy","opc_locked"];
  const api=async (_,body)=>{
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Film",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList") return Response.json({id,companies,items:[]});
    if (body.action==="memorySave") throw Object.assign(Error(),{code:errors.shift(),status:409});
    throw Error(body.action);
  };
  const reset=installCompany({el,api,locale:"en",localOnly:true,privateProfile:true,owner:()=>"desktop"});
  reset("pilot");
  panel.open=true;
  panel.ontoggle();
  for (const label of ["Film",t("memoryLibrary"),t("memoryAdd")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(b=>b.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  }
  const form=panel.querySelector("[data-memory-editor]");
  form.querySelector('[name="title"]').value="Work";
  form.querySelector('[name="noteText"]').value="Studio notes";
  form.requestSubmit();
  await vi.waitFor(()=>expect(el("opcStatus").textContent).toContain(t("opc_busy")));
  expect(form.isConnected).toBe(true);
  expect(form.querySelector('[name="noteText"]').value).toBe("Studio notes");
  form.requestSubmit();
  await vi.waitFor(()=>expect(el("opcContent").children).toHaveLength(0));
  expect(errors).toHaveLength(0);
});

it.each([false,true])("retries an interrupted file from the current draft without replaying an uncertain save, localOnly=%s",async localOnly=>{
  const window=new Window();
  vi.stubGlobal("document",window.document);
  document.body.innerHTML='<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const panel=el("opc"),t=companyText("en"),ledger=new Ledger(":memory:");
  onTestFinished(()=>ledger.db.close());
  const company=companyStore(ledger.db,{localOnly,privateProfile:localOnly});
  const handle=localOnly ? company : companyProfiles(ledger.db,company);
  const send=body=>ledger.tx(()=>handle("alice",body));
  const {id}=send({action:"create",version:0,profile:{version:1,approved:true,locale:"en",template:"agency",
    stage:"new",consent:false,name:"Film",goal:"Design",product:"Studio",audience:"Teams",source:"QA"}});
  const uploads=[],discarded=[],saves=[];
  const api=async (_,body)=>{
    const result=send(body);
    if (body.action==="memoryPart") {
      if (body.discard) discarded.push(body.upload);
      else uploads.push(body.upload);
    }
    if (body.action==="memorySave") saves.push(body.item);
    if (body.action==="memorySave" || (body.action==="memoryPart" && !body.discard && uploads.length===1))
      throw Object.assign(Error(),{code:"opc_unavailable",status:503});
    return Response.json(result);
  };
  const reset=installCompany({el,api,locale:"en",localOnly,privateProfile:localOnly,owner:()=>"alice"});
  reset(localOnly?"pilot":"profiles");
  panel.open=true;
  panel.ontoggle();
  for (const label of ["Film",t("memoryLibrary"),t("memoryAdd")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(b=>b.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  }
  const form=panel.querySelector("[data-memory-editor]");
  const file=form.querySelector('[name="file"]');
  expect(file.parentElement.dataset.memoryFile).toBe(t("chooseFile"));
  const choose=async(name,note)=>{
    Object.defineProperty(file,"files",{configurable:true,value:[new File([note.padEnd(13000)],name)]});
    file.dispatchEvent(new window.Event("change",{bubbles:true}));
    await vi.waitFor(()=>expect(form.querySelector('[name="noteText"]').value).toBe(note));
    expect(file.parentElement.dataset.memoryFile).toBe(name);
    expect(file.disabled).toBe(false);
  };
  await choose("one.txt","First source");
  const approved=form.querySelector('[name="approved"]');
  approved.click();
  const submit=form.querySelector("button[type=submit]");
  form.requestSubmit();
  await vi.waitFor(()=>expect(discarded).toHaveLength(1));
  expect(uploads).toEqual(discarded);
  expect(submit.disabled).toBe(false);
  expect(saves).toHaveLength(0);
  form.requestSubmit();
  await vi.waitFor(()=>expect(submit.disabled).toBe(true));
  expect(new Set(uploads).size).toBe(2);
  expect(saves).toHaveLength(1);
  await choose("two.txt","Second source");
  expect(approved.checked).toBe(false);
  expect(submit.disabled).toBe(true);
  submit.disabled=false;
  form.requestSubmit();
  expect(el("opcContent").inert).toBe(false);
  const retry=el("opcStatus").querySelector("button");
  retry.click();
  panel.querySelector("[data-discard] button").click();
  expect(form.isConnected).toBe(true);
  expect(form.querySelector('[name="noteText"]').value).toBe("Second source");
  retry.click();
  panel.querySelector("[data-discard] button:last-child").click();
  await vi.waitFor(()=>expect(form.isConnected).toBe(false));
  expect(uploads).toHaveLength(2);
  expect(saves).toHaveLength(1);
  expect(send({action:"memoryList",id}).items).toEqual([
    expect.objectContaining({approved:true,note:"First source",file:expect.objectContaining({name:"one.txt"})})]);
  expect(kenMemory(ledger.db,"alice",id).context().references.map(row=>row.note)).toEqual(["First source"]);
});
