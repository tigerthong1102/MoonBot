// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { goalView, goalText, setGoalLabels } from "./opc-goal-view.js";
import en from "../src/locales/en.json" with {type:"json"};
import viLabels from "../src/locales/vi.json" with {type:"json"};

setGoalLabels({en,vi:viLabels});

it("explains a blocked pricing lookup in the selected language", () => {
  for (const [locale, message] of [["en", "approved pricing source"], ["vi", "trang giá đã chọn"]]) {
    const objective = { status: "blocked", reason: "opc_research_failed", calls: [], answers: [] };
    const view = goalView({ objective }, { node, locale, t: (key) => key });
    expect(view.textContent).toContain(message);
  }
});

it("uses desktop catalog labels for local cash imports and defers shared copy", () => {
  expect(goalText("vi", "kenGoal.importCash")).toBe("Nhập bảng CSV hoặc TSV trên máy");
  expect(goalText("en", "kenGoal.importCash")).toBe("Import a local CSV or TSV");
  expect(goalText("vi", "goalField")).toBeUndefined();
});

it("keeps Stop focused, sends the latest revision and ignores polls after completion", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers();
  const late = Promise.withResolvers();
  const notice = node("div");
  const objective = { id: "goal", attempt: 2, status: "proposed", roles: [], calls: [], answers: [], limit: 3 };
  const read = (revision, calls) => ({ json: async () => ({
    revision, objective: { ...objective, status: "running", calls },
  }) });
  const api = vi.fn()
    .mockResolvedValueOnce(read(5, []))
    .mockResolvedValueOnce(read(6, [{ role: "sales" }]))
    .mockResolvedValueOnce({})
    .mockReturnValueOnce(late.promise);
  const view = goalView({ id: "co", objective }, {
    node, notice, api, request: () => pending.promise, locale: "vi", t: (key) => key,
  });
  document.body.append(view, notice);
  try {
    view.querySelector("button").click();
    await vi.advanceTimersByTimeAsync(1000);
    const stop = notice.querySelector("button");
    stop.focus();
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.activeElement === stop).toBe(true);
    expect(notice.querySelector('[role="status"]').textContent).toContain("1/3");
    stop.click();
    expect(api).toHaveBeenLastCalledWith("opc", {
      action: "kenStop", confirm: "co", id: "co", objective: "goal", attempt: 2, revision: 6,
    });
    await vi.advanceTimersByTimeAsync(1000);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    notice.textContent = "Done";
    late.resolve(read(7, []));
    await vi.advanceTimersByTimeAsync(0);
    expect(notice.textContent).toBe("Done");
  } finally {
    pending.resolve();
    view.remove();
    notice.remove();
    vi.useRealTimers();
  }
});

it.each(["en","vi"])("lists the full local inventory, retains the explicit pick and never auto-switches in %s",async locale=>{
  const {companyText}=await import("../apps/ai-pilot/opc-copy.js");
  const t=companyText(locale),request=vi.fn();
  const rows=Array.from({length:513},(_,i)=>({id:"org/qwen:"+i,available:i!==0}));
  const api=vi.fn(async()=>({json:async()=>rows}));
  const profile={locale,goal:"Plan a launch",audience:"Studios",product:"Calendar",consent:true};
  const view=goalView({id:"company",profile,revision:2},{node,t,request,locale,api});
  document.body.append(view);
  try {
    const select=view.querySelector(":scope > label select");
    const control=label=>Array.from(view.querySelectorAll("button")).find(b=>b.textContent===label);
    const auto=control(goalText(locale,"kenGoal.auto"));
    const refresh=control(goalText(locale,"kenGoal.refreshLocal")),plan=control(goalText(locale,"kenGoal.ask"));
    await vi.waitFor(()=>expect(select.options.length).toBe(514));
    expect(api).toHaveBeenCalledExactlyOnceWith("opc",{action:"localModels"});
    expect(select.value).toBe("");
    expect(select.options[1].disabled).toBe(true);
    expect(select.options[1].textContent).toContain(goalText(locale,"kenGoal.localUnavailable"));
    const role=view.querySelector('input[type="checkbox"]:not(:disabled)');
    role.checked=true;
    role.dispatchEvent(new Event("input",{bubbles:true}));
    expect(plan.disabled).toBe(true);
    expect(auto.disabled).toBe(true);
    const chosen=rows.at(-1).id;
    const trigger=view.querySelector(":scope > label [data-select-trigger]");
    expect(trigger.getAttribute("aria-label")).toBe(goalText(locale,"kenGoal.installedModel"));
    trigger.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));
    await vi.waitFor(()=>expect(document.querySelector('[role="listbox"]')).toBeTruthy());
    document.querySelector('[role="listbox"]').dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    await vi.waitFor(()=>expect(trigger.textContent).toContain(chosen));
    expect(plan.disabled).toBe(false);
    expect(auto.disabled).toBe(false);
    rows.reverse();
    refresh.click();
    expect(plan.disabled).toBe(true);
    expect(auto.disabled).toBe(true);
    await vi.waitFor(()=>expect(plan.disabled).toBe(false));
    expect(select.value).toBe(chosen);
    expect(request).not.toHaveBeenCalled();
    auto.click();
    expect(request).toHaveBeenCalledWith("kenPlan",expect.objectContaining({model:chosen,autoTeam:true}));
    request.mockClear();
    plan.click();
    expect(request).toHaveBeenCalledWith("kenPlan",expect.objectContaining({model:chosen}));
    api.mockRejectedValueOnce(new Error("offline"));
    refresh.click();
    await vi.waitFor(()=>expect(view.textContent).toContain(goalText(locale,"kenGoal.localOffline")));
    expect(select.value).toBe(chosen);
    expect(plan.disabled).toBe(true);
    expect(auto.disabled).toBe(true);
    rows.shift();
    refresh.click();
    await vi.waitFor(()=>expect(refresh.disabled).toBe(false));
    expect(select.value).toBe(chosen);
    expect(select.selectedOptions[0].disabled).toBe(true);
    expect(plan.disabled).toBe(true);
    expect(auto.disabled).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {view.remove();}
});

it("shows the reviewed quote in history after the company changes its price",()=>{
  const previousGoals=[{goal:"Reply",model:"local",calls:[],answers:[{key:"sales",deliverable:"Our original reply",exact:"$20 per seat"}]}];
  const objective={status:"blocked",reason:"opc_research_failed",calls:[],answers:[]};
  const view=goalView({previousGoals,objective,profile:{quote:"$40 per seat"}},{node,locale:"en",t:key=>key});
  const history=view.querySelector("details").textContent;
  expect(history).toContain("Our original reply");
  expect(history).toContain("$20 per seat");
  expect(history).not.toContain("$40 per seat");
});

function node(tag, text = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

it.each([
  ["vi", ["Góp ý cho Bán hàng", "Góp ý cho Tiếp thị"]],
  ["en", ["Feedback for Sales", "Feedback for Marketing"]],
])("keeps each specialist's label visible while editing in %s", (locale, expected) => {
  const roles = ["sales", "marketing"];
  const objective = {
    status: "review", calls: [], limit: 4, roles,
    answers: roles.map((key) => ({ key, source: "local" })),
  };
  const view = goalView({ objective, profile: { question: "How much does delivery cost?" } }, { node, locale, t: (key) => key });
  const fields = [...view.querySelectorAll("textarea")];
  expect(fields).toHaveLength(2);
  fields.forEach((field, index) => {
    const submit = field.closest("details").querySelector("button");
    expect(submit.disabled).toBe(true);
    field.value = "Check the numbers";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(field.closest("label")?.textContent).toBe(expected[index]);
    expect(submit.disabled).toBe(false);
  });
});

function render({locale="vi",exact="120.000 VND / studio",quote=exact,stale=false,role="sales"}={}) {
  const node=(tag,label="")=>{
    const element=document.createElement(tag);
    element.textContent=label;
    return element;
  };
  const view=goalView({
    stale,profile:{updatedAt:8,quote},objective:{
      source:8,goal:"Pilot",status:"review",model:"selected",roles:[role],limit:3,calls:[],
      answers:[{key:role,exact,source:"Phiếu sản phẩm <test>",deliverable:"Draft"}],
      summary:{decision:"Check scope",risks:"Review",next:"Verify"},
    },
  },{node,t:k=>k,locale});
  for (const section of view.querySelectorAll("details")) section.remove();
  return view;
}

it("shows the source and exact approved quote outside the collapsed sales draft",()=>{
  const view=render();
  expect(view.textContent).toContain("Báo giá đã duyệt120.000 VND / studio");
  expect(view.textContent).toContain("Nguồn báo giáPhiếu sản phẩm <test>");
  expect(view.querySelector("test")).toBeNull();
  expect(render({locale:"en"}).textContent).toContain("Approved quote");
});
it("distinguishes missing, stale, changed and unrelated terms",()=>{
  expect(render({exact:""}).textContent).toContain("chưa có báo giá đã duyệt");
  for (const options of [{stale:true},{quote:"different"}]) {
    const view=render(options);
    expect(view.textContent).toContain("Báo giá cũ");
    expect(view.textContent).not.toContain("Báo giá đã duyệt");
  }
  expect(render({role:"finance"}).textContent).not.toContain("120.000");
});

it("requires source permission, honors each explicit model and shows the remaining call count",()=>{
  const request=vi.fn();
  const objective={id:"run",status:"proposed",roles:["research","film"],autoTeam:true,plan:{research:"Read",film:"Create"},
    calls:[{},{}],limit:5,model:"director:9b",answers:[],sourceUrl:"https://support.google.com/youtube/answer/1311392?hl=en",
    roster:{choices:[{name:"director:9b"},{name:"worker:3b"}],recommended:{film:"director:9b",research:"worker:3b"}}};
  const view=goalView({id:"co",revision:9,objective},{node,locale:"vi",request,t:k=>k});
  expect(view.querySelectorAll("opc-picker [data-select-trigger]")).toHaveLength(2);
  const [first,second]=view.querySelectorAll("select");
  expect(first.value).toBe("director:9b");
  expect(second.value).toBe("director:9b");
  first.value="worker:3b";
  const approve=view.querySelector("button.ui-button");
  expect(approve.disabled).toBe(true);
  expect(view.textContent).toContain("tối đa còn lại · 3");
  const consent=view.querySelector("input[type=checkbox]");
  consent.checked=true;
  consent.dispatchEvent(new Event("change"));
  approve.click();
  expect(request).toHaveBeenCalledWith("kenApprove",expect.objectContaining({model:"director:9b",publicResearch:true,
    departmentModels:{research:"worker:3b",film:"director:9b"}}));
});

it("labels the measurement selector",()=>{
  const objective={status:"accepted",roles:["film"],answers:[],calls:[]};
  const view=goalView({objective},{node,locale:"en",t:k=>k});
  expect(view.querySelector("opc-picker [data-select-trigger]").getAttribute("aria-label")).toBe("Metric to track");
});

it("requires an explicit new selection when a worker tag has changed",()=>{
  const request=vi.fn();
  const objective={id:"run",status:"proposed",roles:["marketing"],autoTeam:true,plan:{marketing:"Review"},
    calls:[{}],limit:3,model:"director:9b",answers:[],reuse:{models:{marketing:"org/worker:3b"},digests:{marketing:"old"}},
    roster:{choices:[{name:"director:9b"},{name:"org/worker:3b",digest:"new"}],unavailable:["embed:1b"],
      recommended:{marketing:"director:9b"}}};
  const view=goalView({id:"co",revision:1,objective},{node,locale:"vi",request,t:k=>k});
  const select=view.querySelector("select"),approve=view.querySelector("button.ui-button");
  expect(select.value).toBe("");
  expect(approve.disabled).toBe(true);
  expect(select.textContent).toContain("chọn lại");
  expect(select.querySelector('[value="embed:1b"]').disabled).toBe(true);
  select.value="org/worker:3b";
  select.dispatchEvent(new Event("change",{bubbles:true}));
  approve.click();
  expect(request).toHaveBeenCalledWith("kenApprove",expect.objectContaining({confirmedModels:{marketing:"new"}}));
});

it("does not assume blanks are zero or carry money across currencies",()=>{
  const request=vi.fn();
  const objective={id:"run",status:"accepted",roles:[],calls:[],answers:[],limit:2,model:"test"};
  const goalUsage={accepted:1,rejected:0,failed:0,abandoned:0,calls:2,input:100,output:60,
    correctionsCount:0,reused:0,ms:700,unknown:0};
  const view=goalView({id:"co",revision:3,objective,goalUsage},{node,locale:"vi",request,t:k=>k});
  const panel=[...view.querySelectorAll("details")].find(d=>d.querySelector("summary").textContent.includes("Chi phí mỗi"));
  const [review,correction,manual,rate,subscription]=panel.querySelectorAll("input");
  const save=panel.querySelector("button.ui-button");
  expect(save.disabled).toBe(true);
  review.value="10";
  correction.value="0";
  manual.value="15";
  rate.value="100000";
  subscription.value="0";
  subscription.dispatchEvent(new Event("input",{bubbles:true}));
  expect(save.disabled).toBe(false);
  save.click();
  expect(request).toHaveBeenCalledWith("kenCost",expect.objectContaining({objective:"run",revision:3,unit:"VND",
    reviewMinutes:10,correctionMinutes:0,hourlyRate:100000,startupBotAllocation:0,tools:null}));
  const unit=panel.querySelector("select");
  unit.value="USD-cent";
  unit.dispatchEvent(new Event("change",{bubbles:true}));
  expect(rate.value).toBe("");
  expect(subscription.value).toBe("");
  expect(manual.value).toBe("15");
});

it.each(["savePlace","lookup"])("keeps an unsent plan through %s only within this company",async action=>{
  const {installCompany}=await import("../apps/ai-pilot/opc-ui.js");
  const panel=node("section");
  const elements={opc:panel,opcTitle:node("h2"),opcContent:node("div"),opcStatus:node("p")};
  const el=id=>elements[id];
  panel.append(elements.opcContent,elements.opcStatus);
  const data={id:"co",revision:1,profile:{name:"Shop",locale:"en",updatedAt:1,goal:"Original",product:"Tea",audience:"Cafes"},
    tasks:[],history:[],location:{formation:"planned",country:"US",state:"CA",city:"Fresno",form:"LLC",operates:"Online",evidence:[]}};
  const api=vi.fn(async(_,body)=>({json:async()=>body.action==="list"?{companies:[{name:"Shop",id:"co"}]}:
    body.action==="localModels"?[{id:"local:1b",available:true}]:body.action==="kenPlace"?{...data,revision:2}:data}));
  installCompany({el,api,owner:()=>"me",locale:"en",localOnly:true,privateProfile:true,goalView,goalText})("pilot");
  panel.open=true;
  panel.ontoggle();
  const click=async text=>{
    const button=await vi.waitFor(()=>{
      const b=[...panel.querySelectorAll("button")].find(x=>x.textContent===text);
      expect(b,elements.opcStatus.textContent).toBeTruthy();
      return b;
    });
    button.click();
  };
  await click("Shop");
  const form=()=>panel.querySelector("[data-ken]");
  await vi.waitFor(()=>expect(form()).toBeTruthy());
  const old=form();
  expect(old.querySelector("details opc-picker [data-select-trigger]").getAttribute("aria-label")).toBe(en["kenGoal.formation"]);
  const goal=() => form().querySelector("textarea");
  const model=() => form().querySelector(':scope > label select');
  const role=()=>[...form().querySelectorAll('input[type="checkbox"]')].find(x=>!x.disabled);
  goal().value="Custom goal";
  await vi.waitFor(()=>expect(model().options.length).toBe(2));
  model().value="local:1b";
  model().dispatchEvent(new Event("change",{bubbles:true}));
  role().checked=true;
  role().dispatchEvent(new Event("input",{bubbles:true}));
  await click(en["kenGoal."+action]);
  await vi.waitFor(()=>expect(form()).not.toBe(old));
  await vi.waitFor(()=>expect(model().options.length).toBe(2));
  const places=api.mock.calls.filter(([,body])=>body.action==="kenPlace");
  expect(places).toHaveLength(1);
  expect(places[0][1]).toMatchObject({action:"kenPlace",id:"co",revision:1});
  expect(places[0][1].lookup===true).toBe(action==="lookup");
  expect(JSON.stringify(api.mock.calls)).not.toMatch(/Custom goal|local:1b/);
  expect([goal().value,model().value,role().checked]).toEqual(["Custom goal","local:1b",true]);
  expect([...form().querySelectorAll("button")].find(b=>b.textContent===en["kenGoal.ask"]).disabled).toBe(false);
  panel.open=false;
  panel.ontoggle();
  panel.open=true;
  panel.ontoggle();
  await click("Shop");
  await vi.waitFor(()=>expect(form()).toBeTruthy());
  expect([goal().value,model().value,role().checked]).toEqual(["Original","",false]);
});
it.each(["vi","en"])("identifies the source actually supplied to Marketing in %s",locale=>{
  for (const [url,source,other] of [
    ["https://support.google.com/youtube/answer/1311392?hl=en","YouTube","n8n"],
    ["https://n8n.io/pricing/","n8n","YouTube"],
  ]) {
    const objective={status:"review",roles:["research","marketing"],calls:[],limit:4,answers:[
      {key:"marketing",evidence:{url,excerpt:"Public reference"},warnings:["missing_citation"]},
    ]};
    const view=goalView({objective,profile:{}},{node,locale,t:key=>key});
    const message=view.querySelector("details[open] p").textContent;
    expect(message).toContain(source);
    expect(message).not.toContain(other);
  }
});

it.each(["paused","stale"])("keeps reviewed history readable without offering new work when %s",state=>{
  const previousGoals=[{goal:"Reply",model:"local",calls:[],answers:[{key:"sales",deliverable:"Our original reply",exact:"$20 per seat"}]}];
  const api=vi.fn();
  const view=goalView({previousGoals,[state]:true,profile:{quote:"$40 per seat"}},{node,locale:"en",t:key=>key,api});
  expect(view.querySelector("details").textContent).toContain("Our original reply");
  expect(view.textContent).toContain("$20 per seat");
  expect(view.textContent).not.toContain("$40 per seat");
  expect(view.querySelector("textarea,select,button")).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it("retains a draft during refresh without enabling a missing local model",async()=>{
  const {localModelPicker}=await import("./opc-goal-view.js");
  const ready=Promise.withResolvers();
  const picker=localModelPicker({node,t:k=>k,initial:"local:1b",api:()=>ready.promise});
  expect(picker.draftModel()).toBe("local:1b");
  expect(picker.selected()).toBe("");
  ready.resolve({json:async()=>[{id:"other:1b",available:true}]});
  await vi.waitFor(()=>expect(picker.refresh.disabled).toBe(false));
  expect(picker.draftModel()).toBe("local:1b");
  expect(picker.selected()).toBe("");
});

it("keeps a missing department assignment unapproved until the owner chooses another model",()=>{
  const request=vi.fn();
  const objective={id:"run",status:"proposed",roles:["marketing"],autoTeam:true,plan:{marketing:"Review"},
    calls:[{}],limit:3,model:"director:9b",answers:[],reuse:{models:{marketing:"org/old:3b"}},
    roster:{choices:[{name:"director:9b"},{name:"org/worker:3b"}],unavailable:["org/old:3b"],
      recommended:{marketing:"director:9b"}}};
  const view=goalView({id:"co",revision:1,objective},{node,locale:"vi",request,t:k=>k});
  const select=view.querySelector("select"),approve=view.querySelector("button.ui-button");
  expect(select.value).toBe("");
  expect(select.querySelector('[value="org/old:3b"]').disabled).toBe(true);
  expect(approve.disabled).toBe(true);
  approve.click();
  expect(request).not.toHaveBeenCalled();
  select.value="org/worker:3b";
  select.dispatchEvent(new Event("change",{bubbles:true}));
  approve.click();
  expect(request).toHaveBeenCalledWith("kenApprove",expect.objectContaining({departmentModels:{marketing:"org/worker:3b"}}));
});

it("replays a stored film once opened without regenerating it or displaying a flagged preview",()=>{
  const film={palette:"plum",hero:"firefly",ending:"lighthouse",captions:["Title","Opening","Turn","Finish"]};
  const draft={key:"film",deliverable:film.captions.join("\n"),film,warnings:[]};
  const previousGoals=[{goal:"Film",model:"local",calls:[],answers:[draft,{...draft,warnings:["stale_film"]}]}];
  const api=vi.fn();
  const context=new Proxy({measureText:()=>({width:1})},{get:(target,key)=>target[key]??(()=>({addColorStop(){}}))});
  const canvas=vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(context);
  const frame=vi.spyOn(window,"requestAnimationFrame").mockReturnValue(1);
  try {
    const view=goalView({previousGoals,paused:true},{node,locale:"en",t:key=>key,api});
    const archive=view.querySelector("details");
    expect(archive.textContent).toContain(draft.deliverable);
    expect(canvas).not.toHaveBeenCalled();
    for (const open of [true,false,true]) {
      archive.open=open;
      archive.dispatchEvent(new Event("toggle"));
    }
    expect(archive.querySelectorAll("canvas")).toHaveLength(1);
    expect(archive.querySelector("canvas").getAttribute("aria-label")).toBe("Title");
    expect(frame).not.toHaveBeenCalled();
    archive.querySelector("button").click();
    expect(frame).toHaveBeenCalledOnce();
    expect(api).not.toHaveBeenCalled();
  } finally {
    frame.mockRestore();
    canvas.mockRestore();
  }
});
