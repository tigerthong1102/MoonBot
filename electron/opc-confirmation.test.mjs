// @vitest-environment happy-dom
import {expect,it,vi} from "vitest";
import {installCompany} from "../apps/ai-pilot/opc-ui.js";
import {kenLabels} from "./native-text.cjs";
import {goalText,goalView,setGoalLabels} from "./opc-goal-view.js";

async function withDraft(check,skill,locale="en") {
  setGoalLabels(kenLabels(locale));
  const el=id=>document.getElementById(id);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><p id="opcStatus"></p><div id="opcContent"></div></details>';
  const company={id:"studio",revision:1,profile:{locale,name:"Studio",goal:"Saved goal",audience:"Local",product:"Test",source:"File",consent:true},tasks:[],history:[]};
  const rows=[{id:"org/first",available:true},{id:"org/second",available:true}];
  const api=vi.fn(async(_,body)=>({json:async()=>({
    list:{companies:[{id:"studio",name:"Studio"}]},visit:company,localModels:rows,kenSkillFind:skill?[skill]:[],
  })[body.action]}));
  const content=el("opcContent");
  const button=text=>[...content.querySelectorAll("button")].find(b=>b.textContent===text);
  const label=key=>goalText(locale,"kenGoal.company."+key);
  const picker=()=>content.querySelector("[data-ken] > label [data-select-trigger]");
  vi.useFakeTimers();
  try {
    const reset=installCompany({el,locale,owner:()=>"desktop",api,localOnly:true,privateProfile:true,goalText,goalView});
    reset("pilot");
    el("opc").open=true;
    el("opc").ontoggle();
    await vi.advanceTimersByTimeAsync(0);
    button("Studio").click();
    await vi.advanceTimersByTimeAsync(0);
    const goal=content.querySelector("[data-ken] > label textarea");
    const role=content.querySelector('[data-ken-roles] input[type="checkbox"]:not(:disabled)');
    goal.value="New unsaved task";
    goal.dispatchEvent(new Event("input",{bubbles:true}));
    role.checked=true;
    role.dispatchEvent(new Event("input",{bubbles:true}));
    const choose=async id=>{
      picker().dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}));
      await vi.advanceTimersByTimeAsync(1);
      document.querySelector('[role="option"][data-value="'+id+'"]').click();
      await vi.advanceTimersByTimeAsync(0);
    };
    await choose("org/second");
    await vi.runOnlyPendingTimersAsync();
    expect(picker().textContent).toContain("org/second");
    api.mockClear();
    await check({api,button,label,content,el,picker,goal,role,reset,choose});
  } finally {
    document.body.replaceChildren();
    vi.useRealTimers();
  }
}

it.each(["delete","revoke"])("preserves the live Ken editor when cancelling %s",async action=>{
  await withDraft(async({api,button,label,content,el,picker,goal,role,reset,choose})=>{
    const trigger=button(label(action));
    trigger.click();
    const cancel=button(label("cancel"));
    const confirm=button(label(action));
    expect(document.activeElement===cancel).toBe(true);
    expect(goal.closest("[hidden]")?.inert).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    if (action==="delete") cancel.click();
    else confirm.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    await vi.runOnlyPendingTimersAsync();
    expect(document.activeElement===trigger).toBe(true);
    expect(goal.isConnected && role.isConnected).toBe(true);
    expect(goal.closest("[hidden]")).toBeNull();
    expect(goal.value).toBe("New unsaved task");
    expect(role.checked).toBe(true);
    expect(picker().textContent).toContain("org/second");
    confirm.click();
    expect(api).not.toHaveBeenCalled();
    trigger.click();
    const title=el("opcTitle");
    title.focus();
    if (action==="delete") title.click();
    else title.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
    await vi.advanceTimersByTimeAsync(1);
    expect(el("opc").open).toBe(true);
    expect(document.activeElement===trigger).toBe(true);
    expect(goal.isConnected && role.isConnected && role.checked).toBe(true);
    expect(goal.value).toBe("New unsaved task");
    expect(picker().textContent).toContain("org/second");
    expect(api).not.toHaveBeenCalled();
    await choose("org/first");
    expect(picker().textContent).toContain("org/first");
    trigger.click();
    const staleCancel=button(label("cancel"));
    reset(null);
    staleCancel.click();
    expect(content.childElementCount).toBe(0);
    expect(api).not.toHaveBeenCalled();
  });
});

it.each(["success","error","opc_stale","opc_local_failed","reset","close"])("serializes skill installation and confirmation on %s",async outcome=>{
  const skill={name:"Skill",ticket:"install",digest:"abc",excerpt:"Instructions",warnings:[]};
  await withDraft(async({api,button,label,content,el,reset})=>{
    const pending=Promise.withResolvers();
    api.mockImplementationOnce(async()=>({json:()=>pending.promise}));
    const install=button(goalText("en","kenGoal.installSkill"));
    const controls=["delete","revoke","exportPrivate","back"].map(action=>button(label(action)));
    install.closest("details").open=true;
    install.focus();
    install.click();
    expect(api.mock.calls.map(([,body])=>body.action)).toEqual(["kenSkillInstall"]);
    expect(content.inert).toBe(true);
    for (const control of controls) control.click();
    expect(api).toHaveBeenCalledOnce();
    expect(content.querySelector("#opcConfirmAction")).toBeNull();
    if (outcome==="reset") reset(null);
    if (outcome==="close") {
      // The summary has closed, but the queued toggle has not yet detached the editor.
      el("opc").ontoggle=null;
      el("opc").open=false;
    }
    if (outcome==="error" || outcome.startsWith("opc_"))
      pending.reject(Object.assign(new Error("Unavailable"),{code:outcome==="error"?undefined:outcome}));
    else pending.resolve({id:"studio",revision:2});
    await vi.advanceTimersByTimeAsync(1);
    if (outcome==="success") {
      expect(api.mock.calls[1][1]).toMatchObject({action:"kenPlan",revision:2,skill:"abc",model:"org/second"});
      expect(api.mock.calls.filter(([,body])=>body.action==="kenPlan")).toHaveLength(1);
    } else {
      expect(api).toHaveBeenCalledOnce();
      if (outcome==="reset") expect(content.childElementCount).toBe(0);
      else if (outcome!=="close") {
        expect(content.inert).toBe(false);
        const local=button(goalText("en","kenGoal.findLocal"));
        const feedback=local.nextElementSibling;
        expect(feedback.getAttribute("role")).toBe("status");
        expect(document.activeElement===(outcome==="opc_stale"?feedback:local)).toBe(true);
        expect(el("opcStatus").querySelector("button")).toBeNull();
        expect(el("opcStatus").textContent).toBe("");
        const error=goalText("en",outcome==="opc_stale"?"kenGoal.skillReopen":"kenGoal.skillFailed");
        expect(feedback.textContent).toBe(error);
        controls[0].click();
        expect(content.querySelector("#opcConfirmAction")).not.toBeNull();
        button(label("cancel")).click();
        expect(content.textContent).toContain(error);
        expect(api).toHaveBeenCalledOnce();
      }
    }
  },skill);
});

const ticket={name:"Public skill",ticket:"one",digest:"abc",excerpt:"Instructions",warnings:[]};
const skillText=key=>goalText("en","kenGoal."+key);
it.each(["opc_changed","opc_local_failed","opc_stale"])("recovers an online install after %s without sharing the draft",async code=>{
  await withDraft(async({api,button,goal,picker,role})=>{
    const online=button(skillText("findOnline"));
    const panel=online.closest("details");
    panel.open=true;
    const input=panel.querySelector('input:not([type="checkbox"])');
    input.value="public topic";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    api.mockResolvedValueOnce({json:async()=>[ticket]});
    online.click();
    await vi.advanceTimersByTimeAsync(0);
    const install=button(skillText("installSkill"));
    api.mockRejectedValueOnce(Object.assign(new Error("Unavailable"),{code}));
    install.focus();
    install.click();
    await vi.advanceTimersByTimeAsync(500);
    const feedback=online.nextElementSibling;
    expect(feedback.getAttribute("role")).toBe("status");
    expect(api.mock.calls.map(([,body])=>body.action)).toEqual(["kenSkillSearch","kenSkillInstall"]);
    expect(goal.value).toBe("New unsaved task");
    expect(picker().textContent).toContain("org/second");
    expect(role.checked).toBe(true);
    if(code==="opc_stale") {
      expect(document.activeElement===feedback).toBe(true);
      goal.value="A revised private task";
      for (const field of [goal,input]) field.dispatchEvent(new Event("input",{bubbles:true}));
      await vi.advanceTimersByTimeAsync(500);
      expect(feedback.textContent).toBe(skillText("skillReopen"));
      expect(button(skillText("findLocal")).disabled).toBe(true);
      expect(online.disabled).toBe(true);
      expect(api).toHaveBeenCalledTimes(2);
    } else {
      expect(document.activeElement===online).toBe(true);
      expect(feedback.textContent).toBe(skillText("skillFailed"));
      expect(online.disabled).toBe(false);
      api.mockResolvedValueOnce({json:async()=>[{...ticket,ticket:"two"}]});
      online.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.mock.calls[2][1]).toMatchObject({action:"kenSkillSearch",term:"public topic",share:true});
      expect(JSON.stringify(api.mock.calls)).not.toContain("New unsaved task");
      expect(feedback.textContent).toBe("");
      expect(button(skillText("installSkill"))).toBeTruthy();
    }
  });
});

it.each([
  ["findLocal","pending"],["findLocal","visible"],["findOnline","pending"],["findOnline","visible"],
  ["findLocal","equal"],
])("discards %s tickets when the public topic changes while %s",async(mode,phase)=>{
  await withDraft(async({api,button})=>{
    const search=button(skillText(mode));
    const input=search.closest("details").querySelector('input:not([type="checkbox"])');
    const pending=Promise.withResolvers();
    api.mockResolvedValueOnce({json:()=>pending.promise});
    const term=phase==="equal"?"New unsaved task":"public topic";
    input.value=term;
    input.dispatchEvent(new Event("input",{bubbles:true}));
    search.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.mock.calls[0][1]).toMatchObject({term,share:mode==="findOnline"});
    let old;
    if (phase!=="pending") {
      pending.resolve([ticket]);
      await vi.advanceTimersByTimeAsync(0);
      old=button(skillText("installSkill"));
      expect(old).toBeTruthy();
    }
    input.value="other topic";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    if (phase==="pending") pending.resolve([ticket]);
    old?.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(api).toHaveBeenCalledOnce();
    expect(button(skillText("installSkill"))).toBeUndefined();
  });
});

it.each([
  ["findLocal","opc_stale",false],["findOnline","opc_changed",false],
  ["findLocal","opc_changed",true],["findOnline","opc_stale",true],
])("recovers %s keyboard focus on %s with moved focus %s",async(mode,code,moved)=>{
  await withDraft(async({api,button,goal})=>{
    const search=button(skillText(mode)),panel=search.closest("details");
    panel.open=true;
    const input=panel.querySelector('input:not([type="checkbox"])');
    input.value="public topic";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    const pending=Promise.withResolvers();
    api.mockResolvedValueOnce({json:()=>pending.promise});
    search.focus();
    expect(document.activeElement===search).toBe(true);
    search.click();
    if (moved) goal.focus();
    pending.reject(Object.assign(new Error(),{code}));
    await vi.advanceTimersByTimeAsync(1);
    const message=search.nextElementSibling;
    expect(message.textContent).toBe(skillText("skillReopen"));
    expect(document.activeElement===(moved?goal:message)).toBe(true);
    expect(search.disabled).toBe(true);
    expect(api).toHaveBeenCalledOnce();
  });
});

it("keeps suggestions from the private brief while a public topic is being drafted",async()=>{
  await withDraft(async({api,button})=>{
    const input=button(skillText("findLocal")).closest("details").querySelector('input:not([type="checkbox"])');
    const suggestion=button(skillText("installSkill"));
    expect(suggestion).toBeTruthy();
    input.value="unsubmitted";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await vi.advanceTimersByTimeAsync(500);
    expect(button(skillText("installSkill"))===suggestion).toBe(true);
    expect(api).not.toHaveBeenCalled();
  },ticket);
});

it("keeps a source recheck visible when a local library search expires",async()=>{
  await withDraft(async({api,button,goal})=>{
    const local=button(skillText("findLocal"));
    api.mockRejectedValueOnce(Object.assign(new Error(),{code:"opc_stale"}));
    local.click();
    await vi.advanceTimersByTimeAsync(0);
    goal.value="Fresh edits";
    goal.dispatchEvent(new Event("input",{bubbles:true}));
    await vi.advanceTimersByTimeAsync(500);
    expect(local.nextElementSibling.textContent).toBe(skillText("skillReopen"));
    expect(local.disabled).toBe(true);
    expect(api).toHaveBeenCalledOnce();
  });
});

it.each([
  ["en","delete",undefined],["fr","delete","opc_changed"],["de","revoke","opc_stale"],["fa","revoke","opc_changed"],
])("keeps the draft after %s %s fails with %s",async(locale,action,code)=>{
  await withDraft(async({api,button,label,el,goal})=>{
    const pending=Promise.withResolvers();
    api.mockImplementationOnce(async()=>({json:()=>pending.promise}));
    const trigger=button(label(action));
    trigger.click();
    const confirm=button(label(action));
    confirm.click();
    el("opcTitle").click();
    expect(el("opc").open).toBe(true);
    expect(api).toHaveBeenCalledOnce();
    pending.reject(Object.assign(new Error("Unavailable"),{code}));
    await vi.advanceTimersByTimeAsync(1);
    const status=el("opcStatus");
    const cancel=button(label("cancel"));
    expect(status.textContent).toBe(label("changeUnconfirmed")+(code==="opc_stale"?" "+label("opc_stale"):""));
    expect(status.querySelector("button")).toBeNull();
    expect(document.activeElement===cancel).toBe(true);
    expect(confirm.disabled).toBe(true);
    expect(confirm.isConnected).toBe(false);
    expect(status.nextElementSibling.firstElementChild===cancel).toBe(true);
    expect(cancel.getAttribute("aria-describedby")).toBe("opcStatus opcConfirmAction");
    confirm.click();
    cancel.click();
    expect(api).toHaveBeenCalledOnce();
    expect(status.textContent).toBe("");
    expect(document.activeElement===trigger).toBe(true);
    expect(goal.isConnected).toBe(true);
    expect(goal.closest("[hidden]")).toBeNull();
    expect(goal.value).toBe("New unsaved task");
  },undefined,locale);
});

it.each(["transport","body"])("unlocks a stalled %s without replaying or applying its late response",async phase=>{
  await withDraft(async({api,button,label,el,content,goal})=>{
    const pending=Promise.withResolvers();
    if (phase==="transport") api.mockReturnValueOnce(pending.promise);
    else api.mockResolvedValueOnce({json:()=>pending.promise});
    const trigger=button(label("delete"));
    trigger.click();
    button(label("delete")).click();
    const signal=api.mock.calls[0][2];
    await vi.advanceTimersByTimeAsync(14999);
    expect(content.inert).toBe(true);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(content.inert).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(el("opcStatus").textContent).toBe(label("changeUnconfirmed"));
    button(label("cancel")).click();
    pending.resolve(phase==="transport"?{json:async()=>({})}:{});
    await vi.advanceTimersByTimeAsync(1);
    expect(api).toHaveBeenCalledOnce();
    expect(document.activeElement===trigger && goal.isConnected).toBe(true);
    expect(goal.value).toBe("New unsaved task");
  });
});

it("restores an earlier recovery action only if no destructive request was sent",async()=>{
  await withDraft(async({api,button,label,el})=>{
    const status=el("opcStatus");
    const retry=document.createElement("button");
    status.append("Review the source",retry);
    button(label("revoke")).click();
    expect(retry.isConnected).toBe(false);
    button(label("cancel")).click();
    expect(status.lastChild===retry).toBe(true);
    expect(status.textContent).toBe("Review the source");
    expect(api).not.toHaveBeenCalled();
  });
});

it("leaves an outside composer focused if a destructive request fails",async()=>{
  await withDraft(async({api,button,label,el})=>{
    const chat=document.createElement("textarea");
    document.body.append(chat);
    const pending=Promise.withResolvers();
    api.mockResolvedValueOnce({json:()=>pending.promise});
    button(label("revoke")).click();
    button(label("revoke")).click();
    chat.focus();
    chat.value="Draft reply";
    pending.reject(new Error("Unavailable"));
    await vi.advanceTimersByTimeAsync(1);
    expect(el("opcStatus").textContent).toBe(label("changeUnconfirmed"));
    expect(document.activeElement===chat).toBe(true);
    expect(chat.value).toBe("Draft reply");
    expect(api).toHaveBeenCalledOnce();
  });
});
