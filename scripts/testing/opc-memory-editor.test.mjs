import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";

afterEach(() => vi.unstubAllGlobals());

async function editSource(localOnly, retired = false, note = "Approved facts", reloadStatus, receipt = item=>item, duplicate = false) {
  vi.stubGlobal("document", new Window().document);
  document.body.innerHTML = '<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const el = id => document.getElementById(id);
  const panel = el("opc"), t = companyText("en"), id = "studio";
  const companies = [{id, name:"Film", work:[{id:"one",title:"First"},{id:"two",title:"Second"}]}];
  const source = {key:"storyboard",revision:2,kind:"note",title:"Storyboard",location:"",note,
    companyIds:[id],workIds:retired ? ["retired"] : ["one","two"],approved:true};
  const saves = [];
  const items = [source];
  if (duplicate) {
    companies.push({ id: "other", name: "Other studio", work: [] });
    items.push({ ...source, key: "storyboard2", companyIds: [id, "other"] });
  }
  const api = async (_,body) => {
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Film",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList" && saves.length && reloadStatus)
      throw Object.assign(Error(),{status:reloadStatus,code:reloadStatus===403 ? "opc_locked" : "opc_unavailable"});
    if (body.action==="memoryList") return Response.json({id,companies,items});
    if (body.action==="memorySave") {
      saves.push(body.item);
      if (source.note!==body.item.note || source.approved!==body.item.approved) Object.assign(source,body.item,{revision:source.revision+1});
      return Response.json(receipt(source));
    }
    throw Error(body.action);
  };
  const reset = installCompany({el,api,locale:"en",localOnly,privateProfile:localOnly,owner:()=>"alice"});
  reset("pilot");
  panel.open = true;
  panel.ontoggle();
  const click = async label => {
    const find = () => Array.from(panel.querySelectorAll(label===t("edit") ? "[data-memory-library] details button" : "button")).find(b=>b.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    const row = find().closest("[data-memory-library] details");
    if (row) row.open = true;
    find().click();
  };
  await click("Film");
  await click(t("memoryLibrary"));
  if (duplicate) {
    await vi.waitFor(()=>expect(panel.querySelectorAll("[data-memory-library] summary")).toHaveLength(2));
    return {panel,t,saves};
  }
  await click(t("edit"));
  const form = panel.querySelector("[data-memory-editor]");
  return {el,panel,t,form,click,saves};
}

it.each([false, true])("identifies same-name sources and every affected company before deletion, localOnly=%s", async localOnly => {
  const {panel,t,saves} = await editSource(localOnly, false, "Notes", undefined, undefined, true);
  const rows = [...panel.querySelectorAll("[data-memory-library] details")];
  expect(rows.map(row=>row.querySelector("summary").textContent)).toEqual(["Storyboard · storyboard","Storyboard · storyboard2"]);
  const selected=rows[1];
  selected.open=true;
  [...selected.querySelectorAll("button")].find(button=>button.textContent===t("memoryRemove")).click();
  const confirm=selected.querySelector("div");
  expect(confirm.textContent).toContain("Storyboard · storyboard2");
  expect(confirm.textContent).toContain("Film · Other studio");
  confirm.querySelector("button").click();
  expect(confirm.isConnected).toBe(false);
  expect(saves).toHaveLength(0);
});

it.each([false, true])("reopens unchanged company sources without a write, localOnly=%s", async localOnly => {
  const {el,panel,t,form,click,saves} = await editSource(localOnly);
  form.querySelector('[name="title"]').value = " Storyboard ";
  const first = form.querySelector('input[value="one"]');
  first.click();
  first.click();
  const consent = form.querySelector('[name="approved"]');
  expect(consent.parentElement.firstChild).toBe(consent);
  consent.click();
  form.requestSubmit();
  await vi.waitFor(()=>expect(form.isConnected).toBe(false));
  expect(saves).toHaveLength(0);
  expect(el("opcStatus").textContent).toBe("");
  await click(t("edit"));
  const again = panel.querySelector("[data-memory-editor]");
  again.querySelector('[name="noteText"]').value = "Updated facts";
  again.requestSubmit();
  await vi.waitFor(()=>expect(again.isConnected).toBe(false));
  expect(saves).toHaveLength(1);
  expect(panel.textContent).toContain("Updated facts");
});

it.each([false, true])("withdraws approval without broadening a retired scope, localOnly=%s", async localOnly => {
  const {form,t,saves} = await editSource(localOnly, true);
  form.querySelector('[name="approved"]').click();
  const title = form.querySelector('[name="title"]');
  title.value = "Changed";
  form.requestSubmit();
  expect(form.textContent).toContain(t("memoryWorkHelp"));
  expect(saves).toHaveLength(0);
  title.value = "Storyboard";
  form.requestSubmit();
  await vi.waitFor(()=>expect(form.isConnected).toBe(false));
  expect(saves).toEqual([expect.objectContaining({
    key:"storyboard",revision:2,approved:false,companyIds:["studio"],workIds:["retired"]
  })]);
});

it.each([false, true])("preserves native line endings on save and withdrawal, localOnly=%s", async localOnly => {
  const original = "Price\r\n100\rUSD";
  const {panel,t,form,click,saves} = await editSource(localOnly, true, original);
  const display = "Price\n100\nUSD";
  form.querySelector('[name="noteText"]').value = display;
  form.requestSubmit();
  await vi.waitFor(()=>expect(form.isConnected).toBe(false));
  expect(saves).toHaveLength(0);
  await click(t("edit"));
  const again = panel.querySelector("[data-memory-editor]");
  again.querySelector('[name="noteText"]').value = display;
  again.querySelector('[name="approved"]').click();
  again.requestSubmit();
  await vi.waitFor(()=>expect(again.isConnected).toBe(false));
  expect(saves).toEqual([expect.objectContaining({
    note:original,revision:2,approved:false,workIds:["retired"]
  })]);
});

it.each(["confirmed","mismatched","unavailable","success label"])("removes only a confirmed source when the list cannot refresh, receipt=%s",async receipt=>{
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const el=id=>document.getElementById(id),panel=el("opc"),t=companyText("en"),id="studio";
  const companies=[{name:"Studio",id,work:[]}],deletes=[];
  const items=["target","sibling"].map(key=>({key,revision:2,title:"Manual",note:key,kind:"note",
    companyIds:[id],workIds:[],approved:true}));
  const api=async (_,body)=>{
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Studio",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList" && !deletes.length) return Response.json({id,companies,items});
    if (body.action==="memoryDelete") {
      deletes.push(body);
      if (receipt==="success label") throw Object.assign(Error(),{status:503,code:"memoryUpdated"});
      if (receipt!=="unavailable") return Response.json({id,key:receipt==="confirmed" ? body.key : "sibling",deleted:true});
    }
    throw Object.assign(Error("Unavailable"),{status:503,code:"opc_unavailable"});
  };
  const reset=installCompany({el,api,locale:"en",profilesOnly:true,owner:()=>"alice"});
  const click=async (label,root=panel)=>{
    const find=()=>Array.from(root.querySelectorAll("button")).find(b=>b.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  };
  reset("profiles");
  panel.open=true;
  panel.ontoggle();
  await click("Studio");
  await click(t("memoryLibrary"));
  await vi.waitFor(()=>expect(panel.querySelectorAll("[data-memory-library] details")).toHaveLength(2));
  const [target,sibling]=panel.querySelectorAll("[data-memory-library] details");
  target.open=true;
  await click(t("memoryRemove"),target);
  await click(t("memoryRemove"),target);
  await vi.waitFor(()=>expect(el("opcStatus").textContent).toContain(t("retry")));
  expect(target.isConnected).toBe(receipt!=="confirmed");
  expect(sibling.isConnected).toBe(true);
  const status=el("opcStatus");
  expect(status.textContent.includes(t("memoryUpdated"))).toBe(receipt==="confirmed");
  if (receipt==="success label") expect(status.textContent).toContain(t("error"));
  if (receipt==="confirmed") {
    expect(document.activeElement).toBe(status.querySelector("button"));
    expect(status.textContent).not.toContain(t("error"));
  }
  await click(t("retry"),el("opcStatus"));
  await vi.waitFor(()=>expect(el("opcContent").querySelector("button")?.textContent).toBe("Studio"));
  expect(deletes).toEqual([{action:"memoryDelete",id,key:"target",revision:2}]);
});

it.each([[503,false],[503,true],[403,false]])("retires a confirmed edit after refresh error %i, discard prompt open=%s",async (status,prompt)=>{
  const {el,panel,t,form,saves}=await editSource(false,false,"Before",status);
  const note=form.querySelector('[name="noteText"]');
  note.value="New facts";
  note.dispatchEvent(new document.defaultView.Event("input",{bubbles:true}));
  if (prompt) {
    form.querySelector('button[type="button"]').click();
    expect(panel.querySelector("[data-discard]")).not.toBeNull();
  }
  form.requestSubmit();
  const notice=el("opcStatus");
  await vi.waitFor(()=>expect(notice.querySelector("button")).toBeTruthy());
  expect(form.isConnected).toBe(false);
  expect(panel.querySelector("[data-discard]")).toBeNull();
  expect(notice.textContent.includes(t("memoryUpdated"))).toBe(status===503);
  if (status===503) expect(document.activeElement).toBe(notice.querySelector("button"));
  else expect(el("opcContent").childElementCount).toBe(0);
  notice.querySelector("button").click();
  expect(panel.querySelector("[data-discard]")).toBeNull();
  await vi.waitFor(()=>expect(el("opcContent").querySelector("button")?.textContent).toBe("Film"));
  expect(saves).toHaveLength(1);
});

it.each([
  {companyIds:["elsewhere"]},{workIds:["one","one"]},{approved:true},{note:"Other"},
  {key:"other"},{revision:4},{file:{name:"extra.txt",type:"text/plain",size:7}}
])("does not report a mismatched edit as saved for %o",async mismatch=>{
  const {el,t,form,saves}=await editSource(false,false,"Before",503,item=>({...item,...mismatch}));
  const note=form.querySelector('[name="noteText"]');
  note.value="After";
  note.dispatchEvent(new document.defaultView.Event("input",{bubbles:true}));
  form.querySelector('[name="approved"]').checked=false;
  form.requestSubmit();
  const notice=el("opcStatus");
  await vi.waitFor(()=>expect(notice.querySelector("button")).toBeTruthy());
  expect(notice.textContent).not.toContain(t("memoryUpdated"));
  expect(form.isConnected).toBe(true);
  expect(note.value).toBe("After");
  expect(form.querySelector('button[type="submit"]').disabled).toBe(true);
  form.requestSubmit();
  expect(saves).toHaveLength(1);
});

it.each([503,200])("accepts reordered work and leaves the next settings field in view during a %i refresh",async status=>{
  const {el,t,form}=await editSource(false,false,"Before",status===200 ? undefined : status,item=>({...item,workIds:[...item.workIds].reverse()}));
  const other=document.createElement("input");
  el("opc").before(other);
  el("opcContent").getBoundingClientRect=()=>({top:300});
  el("opcStatus").getBoundingClientRect=()=>({top:210});
  el("tools").scrollTop=60;
  form.querySelector('[name="noteText"]').value="After";
  form.requestSubmit();
  other.focus();
  await vi.waitFor(()=>expect(el("opcContent").inert).toBe(false));
  if (status===503) expect(el("opcStatus").textContent).toContain(t("memoryUpdated"));
  else expect(el("opcContent").querySelector("[data-memory-library]")).toBeTruthy();
  expect(el("tools").scrollTop).toBe(60);
  expect(document.activeElement).toBe(other);
  expect(form.isConnected).toBe(false);
});

it("keeps the draft if a failed save returns a success label as its error code",async()=>{
  const {el,form,saves,t}=await editSource(false,false,"Before",undefined,()=>{
    throw Object.assign(Error(),{status:503,code:"memoryUpdated"});
  });
  form.querySelector('[name="noteText"]').value="After";
  form.requestSubmit();
  const notice=el("opcStatus");
  await vi.waitFor(()=>expect(notice.querySelector("button")).toBeTruthy());
  expect(notice.textContent).not.toContain(t("memoryUpdated"));
  expect(notice.textContent).toContain(t("error"));
  expect(form.isConnected).toBe(true);
  expect(form.querySelector('button[type="submit"]').disabled).toBe(true);
  expect(saves).toHaveLength(1);
});

it("keeps refresh feedback separate from unconfirmed changes in every shipping language",async()=>{
  const {default:languages}=await import("../../shared/localization/registry.json");
  const english=companyText("en");
  for (const {id,tag} of languages.filter(row=>row.shipping)) {
    const t=companyText(tag);
    expect(t("memoryUpdated")).toBeTruthy();
    expect(t("memoryUpdated")).not.toBe(t("error"));
    expect(t("memoryUpdated")).toBe(companyText(id)("memoryUpdated"));
    expect(t("retry")).toBeTruthy();
    if (id!=="en") {
      expect(t("memoryUpdated")).not.toBe(english("memoryUpdated"));
      expect(t("retry")).not.toBe(english("retry"));
    }
  }
});
