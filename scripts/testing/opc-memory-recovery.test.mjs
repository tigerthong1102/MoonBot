// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import { companySelect } from "../../electron/opc-select.js";
import { leaveBusinessProfile } from "../../src/lib/leave-business-profile.ts";

afterEach(()=>document.body.replaceChildren());

const id="studio",t=companyText("en");
const original={key:"11111111-1111-4111-8111-111111111111",revision:2,kind:"note",
  title:"Hours",note:"Weekdays\r\nonly",location:"HQ",companyIds:[id],workIds:["shop","desk"],approved:false};
const companies=[{id,name:"Studio",work:[{id:"shop",title:"Shop"},{id:"desk",title:"Desk"}]}];

async function studio({desktop=false,create=false,reload,status=503}={}) {
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const el=id=>document.getElementById(id);
  const panel=el("opc"),content=el("opcContent"),notice=el("opcStatus");
  let owner="Alice";
  const calls=[],saves=[];
  const api=async (_,body)=>{
    calls.push(body.action);
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Studio",goal:"Test"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList") {
      const items=create ? [] : [original];
      const updated=saves.length ? await reload({...saves[0],key:original.key,revision:saves[0].revision+1}) : {};
      return Response.json({id,companies,items,...updated});
    }
    if (body.action==="memoryPart") return Response.json(body);
    if (body.action==="memorySave") {
      saves.push(body.item);
      throw Object.assign(Error(),{status,code:status===409 ? "opc_changed" : "opc_unavailable"});
    }
    throw Error(body.action);
  };
  const setup=installCompany({el,api,companySelect,locale:"en",localOnly:desktop,privateProfile:desktop,profilesOnly:!desktop,owner:()=>owner});
  setup(desktop ? "pilot" : "profiles");
  panel.open=true;
  panel.ontoggle();
  for (const label of ["Studio",t("memoryLibrary"),t(create ? "memoryAdd" : "edit")]) {
    const selector=label===t("edit") ? "[data-memory-library] details button" : "button";
    const find=()=>[...content.querySelectorAll(selector)].find(button=>button.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    const row=find().closest("[data-memory-library] details");
    if (row) row.open=true;
    find().click();
  }
  const form=content.querySelector("[data-memory-editor]");
  const write=(name,value)=>{
    const control=form.querySelector('[name="'+name+'"]');
    control.value=value;
    control.dispatchEvent(new Event("input",{bubbles:true}));
  };
  const save=async ()=>{
    form.requestSubmit();
    await vi.waitFor(()=>expect(notice.querySelector("button")).toBeTruthy());
    expect(form.querySelector("button[type=submit]").disabled).toBe(true);
  };
  const retry=async()=>{
    notice.querySelector("button").click();
    await vi.waitFor(()=>expect(content.inert).toBe(false));
  };
  return {form,content,notice,write,save,retry,calls,saves,switchOwner(){owner="Bob";setup("profiles");}};
}

it.each([false,true])("checks the next revision after a lost text save without discarding or resending, desktop=%s",async desktop=>{
  const ui=await studio({desktop,reload:item=>({items:[{...item,workIds:[...item.workIds].reverse()}]})});
  ui.write("noteText","  Weekends  ");
  await ui.save();
  await ui.retry();
  expect(ui.content.querySelector("[data-discard]")).toBeNull();
  expect(ui.content.querySelector("[data-memory-library]")?.textContent).toContain("Weekends");
  expect(ui.calls).toEqual(["list","read","memoryList","memorySave","memoryList"]);
});

it.each([false,true])("shows only the typed changes after a conflicting edit or deletion, deleted=%s",async deleted=>{
  const ui=await studio({status:409,reload:item=>({items:deleted ? [] : [{...item,title:"Other"}]})});
  ui.write("title","My title");
  ui.write("noteText"," Weekdays\nonly\t");
  ui.write("location"," HQ ");
  await ui.save();
  await ui.retry();
  expect(ui.form.isConnected).toBe(false);
  const draft=ui.content.querySelector("[data-memory-draft]");
  expect(draft?.textContent).toContain("My title");
  expect(draft?.textContent).not.toMatch(/Weekdays|HQ|Hours/);
  expect(ui.content.querySelector("button[type=submit]")).toBeNull();
  const close=vi.fn();
  leaveBusinessProfile(ui.content,close);
  expect(close).not.toHaveBeenCalled();
  ui.content.querySelector("[data-discard] button:last-child").click();
  expect(close).toHaveBeenCalledOnce();
  expect(ui.saves).toHaveLength(1);
});

it.each(["refused","paused","revision","content","file","scope"])("does not infer success from a %s mismatch",async mismatch=>{
  const ui=await studio({status:mismatch==="refused" ? 409 : 408,reload:item=>{
    if (mismatch==="revision") item.revision++;
    if (mismatch==="content") item.approved=true;
    if (mismatch==="file") item.file={name:"old.txt",size:12,type:"text/plain"};
    if (mismatch==="scope") item.workIds=["shop"];
    return {items:[item],companies:[{...companies[0],paused:mismatch==="paused"}]};
  }});
  ui.write("noteText","Sat");
  await ui.save();
  await ui.retry();
  expect(ui.content.querySelector("[data-memory-draft]")?.textContent).toContain("Sat");
  expect(ui.content.querySelector("[data-memory-library]")).toBeNull();
  expect(ui.saves).toHaveLength(1);
});

it.each([1,2])("confirms a lost create only with a single new matching text source, candidates=%s",async count=>{
  const ui=await studio({create:true,reload:item=>({items:Array.from({length:count},()=>({...item,key:crypto.randomUUID()}))})});
  ui.write("title","Schedule");
  ui.write("noteText","Weekends");
  await ui.save();
  await ui.retry();
  expect(Boolean(ui.content.querySelector("[data-memory-library]"))).toBe(count===1);
  expect(Boolean(ui.content.querySelector("[data-memory-draft]"))).toBe(count===2);
  expect(ui.saves).toHaveLength(1);
});

it("allows manual correction only after a fresh read shows no write",async()=>{
  let read=0;
  const ui=await studio({reload:()=>{
    if (!read++) throw Object.assign(Error(),{status:503});
    return {items:[original]};
  }});
  ui.write("noteText","My edit");
  await ui.save();
  await ui.retry();
  expect(ui.form.querySelector("button[type=submit]").disabled).toBe(true);
  expect(ui.form.querySelector("textarea").readOnly).toBe(true);
  expect(ui.form.querySelector("select").disabled).toBe(true);
  await ui.retry();
  expect(ui.form.isConnected).toBe(true);
  expect(ui.form.querySelector("textarea").value).toBe("My edit");
  expect(ui.form.querySelector("textarea").readOnly).toBe(false);
  expect(ui.form.querySelector("select").disabled).toBe(false);
  expect(ui.form.querySelector('input[value="studio"]').disabled).toBe(true);
  expect(ui.form.querySelector("button[type=submit]").disabled).toBe(false);
  expect(ui.saves).toHaveLength(1);
});

it("keeps a typed field without restoring a generated excerpt after the original was removed",async()=>{
  const ui=await studio({status:409,reload:()=>({items:[]})});
  ui.write("noteText","");
  const file=ui.form.querySelector('[name="file"]');
  const selection=new DataTransfer();
  selection.items.add(new File(["Old private text"],"Private.txt"));
  file.files=selection.files;
  await file.onchange();
  expect(ui.form.querySelector("textarea").value).toBe("Old private text");
  ui.write("noteText"," Old private text ");
  ui.write("location","New office");
  await ui.save();
  await ui.retry();
  const draft=ui.content.querySelector("[data-memory-draft]");
  expect(draft?.textContent).toContain("New office");
  expect(draft?.textContent).not.toMatch(/Private\.txt|Old private text|Weekdays|Hours/);
  expect(ui.saves).toHaveLength(1);
});

it("clears a pending recovery after losing the company permission",async()=>{
  const ui=await studio({reload:()=>{throw Object.assign(Error(),{status:403,code:"opc_disabled"});}});
  ui.write("noteText","Private correction");
  await ui.save();
  await ui.retry();
  expect(ui.content.childElementCount).toBe(0);
  expect(ui.notice.textContent).not.toContain("Private correction");
  expect(ui.saves).toHaveLength(1);
});

it("drops a late recovery when the account changes",async()=>{
  const pending=Promise.withResolvers();
  const ui=await studio({reload:()=>pending.promise});
  ui.write("noteText","Private correction");
  await ui.save();
  ui.notice.querySelector("button").click();
  await vi.waitFor(()=>expect(ui.calls.at(-1)).toBe("memoryList"));
  ui.switchOwner();
  pending.resolve({items:[]});
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(ui.content.childElementCount).toBe(0);
  expect(ui.notice.textContent).toBe("");
  expect(ui.saves).toHaveLength(1);
});
