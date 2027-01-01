import languageNames from "../../shared/app-language-names.json" with {type:"json"};
import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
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
    return Response.json({list:{companies:[{id:"one",name:"Studio"}]},visit:data,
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
    if(body.action!=="visit") writes.push(body);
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
  expect(await open("pilot","add")).toEqual([...names,t("add")]);
  el("opcContent").querySelectorAll("button")[names.length].click();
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
