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
    expect([...view.querySelectorAll("button")].map(b=>b.textContent)).toContain(goalText(locale,"kenGoal.archive"));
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

it.each(["en","vi"])("opens Ken for any question before optional company setup or manual roles in %s",async locale=>{
  const {companyText}=await import("../apps/ai-pilot/opc-copy.js");
  const api=vi.fn(async()=>({json:async()=>[]}));
  const profile={locale,goal:"Translate a sentence",audience:"Students",product:"Class",consent:true};
  const view=goalView({id:"company",profile,revision:2},{node,t:companyText(locale),request:vi.fn(),locale,api});
  const panels=Array.from(view.querySelectorAll(":scope > details"));
  const [market,place,manual]=panels;
  expect(market.dataset.competitors).toBe("");
  expect(panels.map(p=>p.querySelector("summary").textContent)).toEqual(
    [goalText(locale,"kenGoal.company.marketTitle")+" · 0",...["kenGoal.where","kenGoal.chooseRoles","kenGoal.skills"].map(key=>goalText(locale,key))]);
  expect(panels.every(p=>!p.open)).toBe(true);
  expect(place.querySelector("#companyForms")).toBeTruthy();
  const finance=Array.from(manual.querySelectorAll("label")).find(label=>label.textContent.trimStart().startsWith(goalText(locale,"kenGoal.finance")));
  expect(finance.querySelector("input").disabled).toBe(true);
  expect(finance.textContent).toContain(goalText(locale,"kenGoal.needCash"));
  expect(finance.textContent).not.toContain(companyText(locale)("opc_input_required"));
  expect(manual.textContent).toContain(goalText(locale,"kenGoal.quoteDisclosure"));
  expect(manual.querySelector("button").textContent).toBe(goalText(locale,"kenGoal.ask"));
  expect(view.querySelector('textarea').closest("details")).toBeNull();
  for (const key of ["kenGoal.direct","kenGoal.auto"]) {
    const action=Array.from(view.querySelectorAll(":scope > button")).find(b=>b.textContent===goalText(locale,key));
    expect(Array.from(view.children).indexOf(action)).toBeGreaterThanOrEqual(0);
    expect(Array.from(view.children).indexOf(action)).toBeLessThan(Array.from(view.children).indexOf(place));
  }
  expect(api).toHaveBeenCalledExactlyOnceWith("opc",{action:"localModels"});
});

it.each(["en","vi"])("lists the full local inventory, retains the explicit pick and never auto-switches in %s",async locale=>{
  const {companyText}=await import("../apps/ai-pilot/opc-copy.js");
  const t=companyText(locale),request=vi.fn();
  const rows=Array.from({length:513},(_,i)=>({id:"org/qwen:"+i,available:i!==0}));
  const inventory=vi.fn(async()=>({json:async()=>rows}));
  const api=vi.fn((channel,body)=>body.action==="localModels"
    ?inventory(channel,body):Promise.resolve({json:async()=>[]}));
  const profile={locale,goal:"Plan a launch",audience:"Studios",product:"Calendar",consent:true};
  vi.useFakeTimers();
  let view;
  try {
    view=goalView({id:"company",profile,revision:2},{node,t,request,locale,api});
    document.body.append(view);
    const select=view.querySelector(":scope > label select");
    const control=label=>Array.from(view.querySelectorAll("button")).find(b=>b.textContent===label);
    const auto=control(goalText(locale,"kenGoal.auto"));
    const refresh=control(goalText(locale,"kenGoal.refreshLocal")),plan=control(goalText(locale,"kenGoal.ask"));
    await vi.advanceTimersByTimeAsync(0);
    expect(select.options.length).toBe(514);
    expect(api).toHaveBeenCalledExactlyOnceWith("opc",{action:"localModels"});
    await vi.runOnlyPendingTimersAsync();
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenNthCalledWith(2,"opc",expect.objectContaining({
      action:"kenSkillFind",term:profile.goal,share:false,id:"company",
    }));
    expect(inventory).toHaveBeenCalledExactlyOnceWith("opc",{action:"localModels"});
    expect(select.value).toBe("");
    expect(select.options[1].disabled).toBe(true);
    expect(select.options[1].textContent).toContain(goalText(locale,"kenGoal.localUnavailable"));
    const role=view.querySelector('[data-ken-roles] input[type="checkbox"]:not(:disabled)');
    role.checked=true;
    role.dispatchEvent(new Event("input",{bubbles:true}));
    expect(plan.disabled).toBe(true);
    expect(auto.disabled).toBe(true);
    const chosen=rows.at(-1).id;
    const trigger=view.querySelector(":scope > label [data-select-trigger]");
    const direct=control(goalText(locale,"kenGoal.direct"));
    expect(direct.disabled).toBe(true);
    expect(trigger.getAttribute("aria-label")).toBe(goalText(locale,"kenGoal.installedModel"));
    trigger.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));
    await vi.waitFor(()=>expect(document.querySelector('[role="listbox"]')).toBeTruthy());
    document.querySelector('[role="listbox"]').dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    await vi.waitFor(()=>expect(trigger.textContent).toContain(chosen));
    expect(plan.disabled).toBe(false);
    expect(auto.disabled).toBe(false);
    expect(direct.disabled).toBe(false);
    direct.click();
    expect(request).toHaveBeenCalledExactlyOnceWith("kenPlan",expect.objectContaining({autoTeam:true,direct:true,goal:profile.goal,model:chosen}));
    request.mockClear();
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
    inventory.mockRejectedValueOnce(new Error("offline"));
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
    await vi.runOnlyPendingTimersAsync();
    expect(api.mock.calls.map(([,body])=>body.action)).toEqual([
      "localModels","kenSkillFind","localModels","localModels","localModels",
    ]);
  } finally {
    view?.remove();
    vi.useRealTimers();
  }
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

it.each(["en","vi"])("shows qualified lead rates only when measured and gates unseen drafts in %s",locale=>{
  const request=vi.fn(),t=k=>goalText(locale,"kenGoal."+k);
  const draw=(measurements=[])=>goalView({id:"co",revision:2,objective:{id:"run",status:"accepted",roles:[],calls:[],answers:[],measurements}},
    {node,locale,request,t:k=>k});
  const initial=draw(),select=initial.querySelector("select");
  const panel=select.closest("details");
  const [target,actual,reach,source]=panel.querySelectorAll("input");
  const save=panel.querySelector("button.ui-button");
  expect(reach.parentElement.hidden).toBe(true);
  select.value="leads";
  select.dispatchEvent(new Event("change",{bubbles:true}));
  expect(reach.parentElement.hidden).toBe(false);
  target.value="4";
  actual.value="2";
  source.value="QA";
  reach.value="1";
  const validate=()=>reach.dispatchEvent(new Event("input",{bubbles:true}));
  validate();
  expect(save.disabled).toBe(true);
  expect(panel.textContent).toContain(t("reachConflict"));
  reach.value="8";
  validate();
  expect(save.disabled).toBe(false);
  save.click();
  expect(request).toHaveBeenCalledWith("kenMeasure",expect.objectContaining({actual:2,target:4,reach:8,metric:"leads"}));
  const row={metric:"leads",target:4,actual:0,gap:4,source:"QA"};
  for(const value of [0,undefined]) {
    const waiting=draw([{...row,reach:value}]);
    expect(waiting.textContent).toContain(t("holdForReach"));
    expect(waiting.textContent).not.toContain(t("adapt"));
    expect(waiting.textContent).not.toContain(t("leadRate"));
  }
  const exposed=draw([{...row,actual:2,reach:8,gap:2}]);
  expect(exposed.textContent).toContain(t("leadRate")+" 25%");
  expect(exposed.textContent).toContain(t("adapt"));
});

it.each([["en","Answer"],["vi","Câu trả lời"]])("shows only the response for standalone advice in %s",(locale,answer)=>{
  const objective={status:"review",autoTeam:true,advisory:true,calls:[],roles:[],answers:[],summary:{decision:"A"}};
  const view=goalView({objective},{node,locale,t:key=>key});
  expect(view.textContent).toContain(answer+"A");
  expect(view.textContent).not.toContain(goalText(locale,"kenGoal.check"));
  expect(view.textContent).not.toContain(goalText(locale,"kenGoal.next"));
  expect(view.textContent).not.toContain(goalText(locale,"kenGoal.noArea"));
  const local=goalView({objective:{...objective,locality:{check:"Local question"}}},{node,locale,t:key=>key});
  expect(local.textContent).toContain("Local question");
  const legacy=goalView({objective:{...objective,advisory:undefined}},{node,locale,t:key=>key});
  expect(legacy.textContent).toContain(goalText(locale,"kenGoal.recommendation")+"A");
});

it("keeps direct questions out of draft approval and shows only answered follow-ups in history",()=>{
  const objective={direct:true,advisory:true,autoTeam:true,status:"review",model:"chosen",
    calls:[],roles:[],answers:[],summary:{decision:"Current response"}};
  const previous={...objective,goal:"Earlier question",summary:{decision:"Earlier response"},
    room:[{status:"answered",question:"Why?",answer:"This is why."},{status:"unverified",answer:"Unverified text"}]};
  const view=goalView({objective,previousGoals:[previous]},{node,locale:"en",t:k=>k});
  expect(view.textContent).toContain("This is why.");
  expect(view.textContent).not.toContain("Unverified text");
  expect(view.querySelector("h3").textContent).toBe(goalText("en","kenGoal.direct"));
  expect(view.querySelector('input[type="checkbox"]:not([data-invest-toggle])')).toBeNull();
  expect(view.querySelector("[data-invest-toggle]").checked).toBe(false);
  expect(view.textContent).toContain(goalText("en","kenGoal.archiveChat"));
  expect([...view.querySelectorAll("button")].map(b=>b.textContent)).toContain(goalText("en","kenGoal.archiveChat"));
  expect(view.querySelector("textarea")).not.toBeNull();
});

it("keeps a rejected advisory field out of acceptance even if the checkbox changes",()=>{
  const objective={status:"review",advisory:true,calls:[],roles:[],answers:[],
    summary:{decision:"Review the source",risks:"B",next:"C",replaced:["decision"]}};
  const view=goalView({objective},{node,locale:"en",t:key=>key});
  const checkbox=view.querySelector('input[type="checkbox"]');
  expect(view.textContent).toContain(goalText("en","kenGoal.invalidAnswer"));
  expect(view.textContent).not.toContain("Review the source");
  expect(checkbox.disabled).toBe(true);
  checkbox.checked=true;
  checkbox.dispatchEvent(new Event("change"));
  const action=name=>[...view.querySelectorAll("button")].find(b=>b.textContent===name);
  expect(action("accept").disabled).toBe(true);
  expect(action("reject").disabled).toBe(false);
});

it.each(["vi","en"])("offers private follow-ups without a team selector in %s",locale=>{
  const request=vi.fn(),objective={id:"goal",autoTeam:true,advisory:true,status:"review",model:"mine",
    summary:{decision:"Suggested approach."},limit:2,calls:[],roles:[],answers:[]};
  const draw=(overrides={})=>goalView({id:"company",revision:8,objective:{...objective,...overrides}},
    {node,locale,request,t:k=>k});
  const view=draw(),question=view.querySelector("textarea"),panel=question.closest("details");
  expect(panel.textContent).toContain(goalText(locale,"kenGoal.followUp"));
  expect(panel.textContent).not.toContain(goalText(locale,"kenGoal.replyBy"));
  const ask=panel.querySelector("button");
  expect(ask.disabled).toBe(true);
  question.value="  Why?  ";
  question.dispatchEvent(new Event("input",{bubbles:true}));
  ask.click();
  expect(request).toHaveBeenCalledWith("kenMeet",expect.objectContaining({
    objective:"goal",target:"ken",model:"mine",question:"Why?",limit:3,revision:8,
  }));
  expect(draw({summary:{decision:"Blocked",replaced:["decision"]}}).querySelector("textarea")).toBeNull();
  const previous=draw({room:[{target:"ken",status:"answered",question:"Why?",answer:"Because.",reused:true}]});
  expect(previous.querySelector("textarea").closest("details").open).toBe(true);
  expect(previous.textContent).toContain(goalText(locale,"kenGoal.reusedAnswer"));
  const unverified=draw({room:[{target:"ken",status:"unverified",question:"Why?",answer:"Unsafe draft"}]});
  expect(unverified.textContent).toContain(goalText(locale,"kenGoal.unverifiedReply"));
  expect(unverified.textContent).not.toContain("Unsafe draft");
  expect(unverified.textContent).not.toContain(goalText(locale,"kenGoal.noReply"));
});

it.each(["vi","en"])("shows uncovered text separately from the draft for owner review in %s",locale=>{
  const objective={autoTeam:true,status:"proposed",model:"local",roles:["draft"],calls:[],answers:[],
    unassigned:["Check external requirements."],plan:{draft:"Create a private outline."},limit:4,
    roster:{choices:[{name:"local"}],recommended:{draft:"local"}}};
  const view=goalView({objective},{node,locale,t:key=>key});
  expect(view.textContent).toContain(goalText(locale,"kenGoal.unassigned")+"Check external requirements.");
  expect(view.textContent).toContain(goalText(locale,"kenGoal.draftRole")+"Create a private outline.");
  expect(view.querySelector("select").value).toBe("local");
});

it.each(["en","vi"])("labels private test inputs separately from actual work in %s",locale=>{
  const syntheticExamples="Example <item>";
  const draw=(key,warnings=[])=>goalView({profile:{},objective:{
    status:"review",calls:[],limit:4,roles:[key],answers:[{key,warnings,syntheticExamples,deliverable:"Task"}],
  }},{node,locale,t:key=>key});
  const view=draw("operations");
  expect(view.textContent).toContain(goalText(locale,"kenGoal.syntheticExamples"));
  expect(view.textContent).toContain(syntheticExamples);
  expect(view.querySelector("item")).toBeNull();
  expect(draw("operations",["outreach"]).textContent).not.toContain(syntheticExamples);
  expect(draw("marketing").textContent).not.toContain(syntheticExamples);
});

it.each(["en","vi"])("lets the owner opt into measuring a direct decision without dispatch in %s",async locale=>{
  let available=true;
  const api=vi.fn(async()=>({json:async()=>[{id:"chosen",available}]}));
  const request=vi.fn(),labels=key=>goalText(locale,"kenGoal."+key);
  const objective={id:"decision",direct:true,advisory:true,autoTeam:true,status:"review",model:"chosen",goal:"Question",
    calls:[],roles:[],answers:[],summary:{decision:"Original answer"}};
  const render=(o=objective,flags={})=>goalView({id:"co",revision:5,objective:o,...flags},{node,locale,request,api,t:key=>key});
  const tracking=view=>[...view.querySelectorAll("summary")].find(s=>s.textContent===labels("trackDecision"))?.parentElement;
  const panel=tracking(render());
  expect(panel.open).toBe(false);
  expect(panel.textContent).toContain("Original answer");
  panel.open=true;
  expect(request).not.toHaveBeenCalled();
  panel.querySelector("button").click();
  expect(request).toHaveBeenCalledExactlyOnceWith("kenAccept",expect.objectContaining({objective:"decision",revision:5,checkedFacts:true}));
  for (const flags of [{paused:true},{stale:true}]) expect(tracking(render(objective,flags))).toBeUndefined();
  expect(tracking(render({...objective,summary:{replaced:["decision"]}}))).toBeUndefined();
  const accepted=render({...objective,status:"accepted",measurements:[{metric:"tests",actual:3,target:5,gap:2,source:"QA"}]});
  expect(accepted.querySelector("h3").textContent).toBe(labels("tracking"));
  await vi.waitFor(()=>expect(accepted.textContent).toContain(labels("adaptDirect")));
  expect(accepted.querySelector("select").closest("details").open).toBe(true);
  expect(tracking(accepted)).toBeUndefined();
  available=false;
  const missing=render({...objective,status:"accepted",measurements:[{metric:"tests",actual:3,target:5,gap:2,source:"QA"}]});
  await vi.waitFor(()=>expect(missing.textContent).toContain(labels("localUnavailable")));
  expect(missing.textContent).not.toContain(labels("adaptDirect"));
  const adapt=[...missing.querySelectorAll("button")].find(el=>el.textContent===labels("adapt"));
  expect(adapt.disabled).toBe(true);
  adapt.click();
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(["en","vi"])("labels the selected result in the conversation and its archive in %s",locale=>{
  const turn={target:"ken",status:"answered",question:"How many?",answer:"2",fact:"gap"};
  const objective={direct:true,advisory:true,autoTeam:true,status:"review",model:"chosen",goal:"Question",
    calls:[],roles:[],answers:[],room:[turn],summary:{decision:"Check."}};
  const view=goalView({objective,previousGoals:[objective]},{node,locale,t:k=>k});
  const labels=[...view.querySelectorAll("strong")].filter(e=>e.textContent==="Ken · "+goalText(locale,"kenGoal.gap"));
  expect(labels).toHaveLength(2);
  for (const label of labels) expect(label.nextElementSibling.textContent).toBe("2");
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
  const role=()=>[...form().querySelectorAll('[data-ken-roles] input[type="checkbox"]')].find(x=>!x.disabled);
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
    document.body.append(view);
    archive.querySelector("button").click();
    expect(frame).toHaveBeenCalledOnce();
    const tick=performance.now()+16;
    frame.mock.calls[0][0](tick);
    expect(frame).toHaveBeenCalledTimes(2);
    const draws=canvas.mock.calls.length;
    view.hidden=true;
    frame.mock.calls[1][0](tick+16);
    expect(frame).toHaveBeenCalledTimes(2);
    expect(canvas).toHaveBeenCalledTimes(draws);
    view.remove();
    expect(api).not.toHaveBeenCalled();
  } finally {
    frame.mockRestore();
    canvas.mockRestore();
  }
});

it("separates long decisions and keeps numbers, units and literal markup intact", async()=>{
  const {reading}=await import("./opc-reading.js");
  const intro="Chi phí: "+"tính cả phí ".repeat(10)+"0,25 USD.";
  const original=intro+" Giữ trần 1.25 USD.\n\n**Kết luận** giữ nguyên.\nhttps://example.test\n<b>literal</b>";
  const view=reading(node,original);
  expect(view.textContent).toBe(original);
  expect(view.querySelectorAll("span")).toHaveLength(5);
  expect([...view.querySelectorAll("b")].map(b=>b.textContent)).toEqual(["Chi phí:","Kết luận"]);
  expect(view.querySelector("a")).toBeNull();
});

it("lays out lists and financial tables without moving missing figures or interpreting HTML", async()=>{
  const {reading}=await import("./opc-reading.js");
  const source="## Budget\n- **Risk:** 10%\n|A|B|C|\n|:---|---|---:|\n|X||−30|\n|Y|8|1.25|\nEnd <a>literal</a>";
  const view=reading(node,source);
  expect(view.textContent).toBe(source);
  expect([...view.querySelectorAll("b")].map(b=>b.textContent)).toEqual(["Budget","Risk:"]);
  expect([...view.querySelectorAll("[role=cell]")].map(c=>c.textContent)).toEqual(["X","","−30","Y","8","1.25"]);
  expect(view.querySelector("a")).toBeNull();
  expect(reading(node,"Talk | sales\nweeks | peak | average").querySelector("[role=table]")).toBeNull();
});

it("keeps all sentences within their own bullet even when the item is long",async()=>{
  const {reading}=await import("./opc-reading.js");
  const first="- **Options:** "+"check the assumptions ".repeat(7)+". Compare again.";
  const view=reading(node,first+"\n- Next");
  expect(view.querySelector("[data-bullet]").textContent).toBe(first);
  expect(view.querySelectorAll(":scope > span")).toHaveLength(2);
});

it.each(["en","vi"])("previews the latest direct answer and pins the approved turn in %s",locale=>{
  const request=vi.fn(),labels=key=>goalText(locale,"kenGoal."+key);
  const room=[{status:"answered",target:"ken",question:"Reduce cash cap",answer:"Revised choice"}];
  const objective={id:"decision",direct:true,advisory:true,autoTeam:true,status:"review",model:"chosen",goal:"Original question",
    room,calls:[],roles:[],answers:[],summary:{decision:"Old choice"}};
  const render=overrides=>goalView({id:"co",revision:6,objective:{...objective,...overrides}},{node,locale,request,t:key=>key});
  const tracking=view=>[...view.querySelectorAll("summary")].find(s=>s.textContent===labels("trackDecision"))?.parentElement;
  const decision=view=>view.querySelector("[data-ken-decision]").textContent;
  const view=render({});
  expect(decision(view)).toContain("Revised choice");
  const confirm=tracking(view);
  expect(confirm.textContent).toContain("Reduce cash cap");
  expect(confirm.textContent).toContain("Revised choice");
  expect(confirm.textContent).not.toContain("Old choice");
  confirm.querySelector("button").click();
  expect(request).toHaveBeenCalledExactlyOnceWith("kenAccept",expect.objectContaining({trackTurn:1,revision:6,checkedFacts:true}));
  const pending=render({room:[{...room[0],answer:"Which cap?",needsClarification:true}]});
  expect(decision(pending)).toContain("Which cap?");
  expect(tracking(pending)).toBeUndefined();
  expect(tracking(render({room:[],summary:{decision:"Which cap?",needsClarification:true}}))).toBeUndefined();
  expect(tracking(render({summary:{decision:"Which cap?",needsClarification:true}}))).toBeDefined();
  for (const fact of ["summary","actual"]) {
    const report={...room[0],answer:"Reported count",fact};
    expect(decision(render({room:[report]}))).toContain("Old choice");
    expect(decision(render({room:[...room,report]}))).toContain("Revised choice");
  }
  const later=[...room,{...room[0],answer:"Other question"}];
  expect(decision(render({status:"accepted",trackTurn:1,room:later}))).toContain("Revised choice");
  expect(decision(render({status:"accepted",room:later}))).toContain("Old choice");
  for(const status of ["failed","unverified"]) {
    const held=render({room:[...room,{status,target:"ken",question:"Withdraw this offer"}]});
    expect(tracking(held)).toBeUndefined();
    expect(decision(held)).not.toContain("Old choice");
  }
});

it("allows wrapping a Ken calculation at operators without modifying the copied evidence", async () => {
  const { reading } = await import("./opc-reading.js");
  const source = "**Kho** 120−20−20%×90%×200−10%×300=34 USD\n3,75%×1.200=45 ۱۰٪×۳۰۰\nhttps://a.test/?n=10+20 2026-02-01 ABC=42 -8 1/2";
  const report = reading(node, source);
  expect(report.textContent).toBe(source);
  expect([...report.querySelectorAll("wbr")].map(b => b.previousSibling.textContent.at(-1)).join("")).toBe("−−××−×=×=×");
  expect(report.querySelector("a")).toBeNull();
});

it("keeps numeric breaks inside Ken headings and bold text without changing the original report", async () => {
  const { reading } = await import("./opc-reading.js");
  const formula = "120−20−20%×90%×200−10%×300=34 USD";
  const source = `# ${formula}\n**${formula}** confirmed\n**https://a.test/?n=10+20**`;
  const report = reading(node, source);
  expect(report.textContent).toBe(source);
  const headings = [...report.querySelectorAll("b")];
  expect(headings.map(h => h.querySelectorAll("wbr").length)).toEqual([7, 7, 0]);
  expect(headings[0].textContent).toBe(formula);
  expect(report.querySelector("a")).toBeNull();
});

it("isolates complete arithmetic in RTL prose and keeps the currency separator", async () => {
  const { reading } = await import("./opc-reading.js");
  const source = "לפני 120−20 אחרי (120)×(300)×(450)×(520)\u00a0EUR";
  const report = reading(node, source);
  expect(report.textContent).toBe(source);
  const runs = [...report.querySelectorAll('bdi[dir="ltr"]')];
  expect(runs.map(run => run.textContent)).toEqual(["120−20", "(120)×(300)×(450)×(520)"]);
  expect(runs[1].querySelectorAll("wbr")).toHaveLength(3);
  const grouped = "לפני 1\u202f200−20 אחרי ١\u00a0٢٠٠−٢٠\u00a0EUR";
  const paragraph = reading(node, grouped);
  expect(paragraph.textContent).toBe(grouped);
  expect([...paragraph.querySelectorAll('bdi > bdo[dir="ltr"]')].map(el => el.textContent))
    .toEqual(["1\u202f200−20", "١\u00a0٢٠٠−٢٠"]);
});

it("keeps sentence punctuation outside Ken calculation direction overrides", async () => {
  const { reading } = await import("./opc-reading.js");
  for (const mark of [",", ".", "?", "،", "؟", "。"]) {
    const source = "לפני “120−20”" + mark + " 120−20" + mark;
    const report = reading(node, source);
    expect(report.textContent).toBe(source);
    expect([...report.querySelectorAll("bdi")].map(run => run.textContent)).toEqual(["120−20", "120−20"]);
  }
});

it("keeps localized percentages and explicit ASCII equations intact", async () => {
  const { reading } = await import("./opc-reading.js");
  const equations = ["20\u00a0%×300=60", "٢٠\u202f٪×٣٠٠=٦٠", "7-2=8", "4*5=7", "30/3=10"];
  const source = [...equations, "2026-02-01", "1/2", "-8"].join(" ");
  const report = reading(node, source);
  expect(report.textContent).toBe(source);
  const runs = [...report.querySelectorAll("bdi")];
  expect(runs.map(el => el.textContent)).toEqual(equations);
  expect(runs.map(el => el.querySelectorAll("wbr").length)).toEqual([2, 2, 2, 2, 2]);
});

it("isolates spaced calculations and signed operands including locale-formatted percentages", async () => {
  const { reading } = await import("./opc-reading.js");
  const percent = new Intl.NumberFormat("ar-EG", { style: "percent" }).format(0.2);
  for (const equation of ["120−20 = 100", "120 − 20", percent + "×٣٠٠=٦٠", "10÷−2", "10−20=−10", "10÷-2"]) {
    const source = "לפני " + equation + " אחרי";
    const report = reading(node, source);
    expect(report.textContent).toBe(source);
    expect(report.querySelector("bdi")?.textContent).toBe(equation);
    expect(report.querySelectorAll("wbr")).toHaveLength(equation.includes("=") ? 2 : 1);
  }
});

it("keeps unary signs with Arabic digits and prose delimiters outside numeric runs", async () => {
  const { reading } = await import("./opc-reading.js");
  const expression = "٣×\u061c-١٢";
  const source = "المجموع (بعد " + expression + ") اليوم 10÷2=5,000USD 10÷2=5.000USD";
  const report = reading(node, source);
  expect(report.textContent).toBe(source);
  expect([...report.querySelectorAll("bdi")].map(el => el.textContent)).toEqual([expression]);
  expect(report.querySelectorAll("wbr")).toHaveLength(1);
});

it("preserves balanced operands and separately formatted percentages", async () => {
  const { reading } = await import("./opc-reading.js");
  const source = "Cost (net 3×2) + (4×5) and 20%×30%\u00a010%×50%";
  const report = reading(node, source);
  expect(report.textContent).toBe(source);
  expect([...report.querySelectorAll("bdi")].map(el => el.textContent)).toEqual(["3×2", "(4×5)", "20%×30%", "10%×50%"]);
});

it("leaves connectors between calculations outside the directional override", async () => {
  const { reading } = await import("./opc-reading.js");
  const loss = reading(node, "Net loss (FY 2025) −4×5=−20");
  expect(loss.querySelector("bdi")?.textContent).toBe("−4×5=−20");
  for (const op of ["+", "×", "−", "÷", " + ", "× ", " ×"]) {
    const source = "Cost (net 3×2)" + op + "(4×5)";
    const report = reading(node, source);
    expect(report.textContent).toBe(source);
    expect([...report.querySelectorAll("bdi")].map(el => el.textContent)).toEqual(["3×2", "(4×5)"]);
  }
});
