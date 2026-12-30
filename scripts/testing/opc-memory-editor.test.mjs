import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";

afterEach(() => vi.unstubAllGlobals());

async function editSource(localOnly, retired = false, note = "Approved facts") {
  vi.stubGlobal("document", new Window().document);
  document.body.innerHTML = '<details id="tools" open><summary>Settings</summary><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const el = id => document.getElementById(id);
  const panel = el("opc"), t = companyText("en"), id = "studio";
  const companies = [{id, name:"Film", work:[{id:"one",title:"First"},{id:"two",title:"Second"}]}];
  const source = {key:"storyboard",revision:2,kind:"note",title:"Storyboard",location:"",note,
    companyIds:[id],workIds:retired ? ["retired"] : ["one","two"],approved:true};
  const saves = [];
  const api = async (_,body) => {
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Film",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList") return Response.json({id,companies,items:[source]});
    if (body.action==="memorySave") {
      saves.push(body.item);
      if (source.note!==body.item.note || source.approved!==body.item.approved) Object.assign(source,body.item,{revision:source.revision+1});
      return Response.json(source);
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
  await click(t("edit"));
  const form = panel.querySelector("[data-memory-editor]");
  return {el,panel,t,form,click,saves};
}

it.each([false, true])("reopens unchanged company sources without a write, localOnly=%s", async localOnly => {
  const {el,panel,t,form,click,saves} = await editSource(localOnly);
  form.querySelector('[name="title"]').value = " Storyboard ";
  const first = form.querySelector('input[value="one"]');
  first.click();
  first.click();
  form.querySelector('[name="approved"]').click();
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
