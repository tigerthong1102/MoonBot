import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";

afterEach(()=>vi.unstubAllGlobals());

async function editor(prior,receipt=item=>item) {
  const window=new Window();
  vi.stubGlobal("document",window.document);
  document.body.innerHTML='<details open><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const el=id=>document.getElementById(id);
  const id="studio",companies=[{id,name:"Studio",work:[]}],t=companyText("en"),panel=el("opc");
  const saves=[],parts=[];
  const api=async (_,body)=>{
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Studio",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList") return Response.json({id,companies,items:prior ? [prior] : []});
    if (body.action==="memoryPart") {
      parts.push(body);
      return Response.json(body);
    }
    if (body.action==="memorySave") {
      saves.push(body);
      return Response.json(receipt({...body.item,key:body.item.key || crypto.randomUUID(),revision:body.item.revision+1,
        file:body.file ?? prior?.file}));
    }
    throw Error(body.action);
  };
  const setup=installCompany({el,api,locale:"en",owner:()=>"alice"});
  setup("profiles");
  panel.open=true;
  panel.ontoggle();
  for (const label of ["Studio",t("memoryLibrary"),t(prior ? "edit" : "memoryAdd")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(b=>b.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    const row=find().closest("[data-memory-library] details");
    if (row) row.open=true;
    find().click();
  }
  const form=panel.querySelector("[data-memory-editor]");
  const field=name=>form.querySelector('[name="'+name+'"]');
  const choose=async (name,contents)=>{
    const file=field("file");
    const selection=new window.DataTransfer();
    if (name) selection.items.add(new window.File([contents],name));
    file.files=selection.files;
    await file.onchange();
  };
  const write=(name,value)=>{
    const control=field(name);
    control.value=value;
    control.dispatchEvent(new window.Event("input",{bubbles:true}));
    control.dispatchEvent(new window.Event("change",{bubbles:true}));
  };
  return {form,field,choose,write,saves,parts};
}

it("replaces the generated title and text together with the file, and requires fresh approval",async()=>{
  const {form,field,choose,saves}=await editor();
  await choose("A.txt","first");
  expect(field("title").value).toBe("A.txt");
  expect(field("noteText").value).toBe("first");
  field("approved").checked=true;
  await choose("B.txt","second");
  expect(field("title").value).toBe("B.txt");
  expect(field("noteText").value).toBe("second");
  expect(field("approved").checked).toBe(false);
  form.requestSubmit();
  await vi.waitFor(()=>expect(saves).toHaveLength(1));
  await vi.waitFor(()=>expect(form.isConnected).toBe(false));
  expect(saves[0]).toMatchObject({item:{title:"B.txt",note:"second",approved:false},file:{name:"B.txt"}});
});

it.each(["replace","undo"])("ignores whitespace edits to auto-filled fields on file %s",async change=>{
  const {form,field,choose,write}=await editor();
  await choose("First.txt","Old\r\nnotes");
  write("title","  First.txt  ");
  write("noteText","\n"+field("noteText").value+"  ");
  if (change==="replace") await choose("Second.txt","New notes");
  else form.querySelector("[data-memory-undo-file]").click();
  expect(field("title").value).toBe(change==="replace" ? "Second.txt" : "");
  expect(field("noteText").value).toBe(change==="replace" ? "New notes" : "");
});

it("keeps manually edited fields and drops a generated excerpt for a non-text replacement",async()=>{
  const {field,choose,write}=await editor();
  await choose("A.txt","first");
  write("title","Manual name");
  await choose("Logo.png","image");
  expect(field("title").value).toBe("Manual name");
  expect(field("kind").value).toBe("image");
  expect(field("noteText").value).toBe("");
  await choose("B.txt","second");
  expect(field("kind").value).toBe("file");
  expect(field("noteText").value).toBe("second");
  write("noteText","Manual excerpt");
  await choose("C.txt","third");
  expect(field("title").value).toBe("Manual name");
  expect(field("noteText").value).toBe("Manual excerpt");
});

it("replaces a saved image with a document and restores the image kind when the choice is cleared",async()=>{
  const prior={key:"logo",revision:3,title:"Brand",note:"Owner review",approved:true,kind:"image",
    location:"",companyIds:["studio"],workIds:[],file:{name:"logo.png",type:"image/png",size:90}};
  const {form,field,choose,saves}=await editor(prior);
  expect(field("approved").checked).toBe(true);
  await choose("brand.md","Updated brand");
  expect(field("kind").value).toBe("file");
  expect(field("approved").checked).toBe(false);
  await choose("");
  expect(field("kind").value).toBe("image");
  await choose("brand.md","Updated brand");
  form.requestSubmit();
  await vi.waitFor(()=>expect(saves).toHaveLength(1));
  expect(saves[0]).toMatchObject({item:{key:"logo",revision:3,kind:"file",title:"Brand",
    note:"Owner review",approved:false},file:{name:"brand.md",type:"text/markdown"}});
});

it("undoes just the selected file and returns to the saved name without discarding typed notes",async()=>{
  const prior={key:"brand",revision:3,title:"Logo",note:"Owner review",approved:true,kind:"image",
    location:"",companyIds:["studio"],workIds:[],file:{name:"logo.png",type:"image/png",size:90}};
  const {form,field,choose,write,saves,parts}=await editor(prior);
  const pick=form.querySelector("[data-memory-file]");
  expect(pick.dataset.memoryFile).toBe("logo.png");
  await choose("brand.md","Updated brand");
  expect(pick.dataset.memoryFile).toBe("brand.md");
  expect(field("file").hasAttribute("aria-description")).toBe(false);
  write("noteText","Keep my notes");
  form.querySelector("[data-memory-undo-file]").click();
  expect(form.querySelector("[data-memory-undo-file]")).toBeNull();
  expect(pick.dataset.memoryFile).toBe("logo.png");
  expect(field("file").getAttribute("aria-description")).toBe("logo.png");
  expect(field("kind").value).toBe("image");
  expect(field("noteText").value).toBe("Keep my notes");
  expect(field("approved").checked).toBe(false);
  expect(field("file").files).toHaveLength(0);
  expect(saves).toEqual([]);
  form.requestSubmit();
  await vi.waitFor(()=>expect(form.isConnected).toBe(false));
  expect(saves).toHaveLength(1);
  expect(saves[0].item).toMatchObject({key:"brand",revision:3,kind:"image",note:"Keep my notes",approved:false});
  expect(saves[0].file).toBeUndefined();
  expect(saves[0].upload).toBeUndefined();
  expect(parts).toEqual([]);
});

it.each([false,true])("only requests discard after undo if the permission changed, approved=%s",async approved=>{
  const prior={key:"logo",revision:3,title:"Brand",note:"Saved notes",approved,kind:"image",
    location:"",companyIds:["studio"],workIds:[],file:{name:"logo.png",type:"image/png",size:90}};
  const {form,choose,saves}=await editor(prior);
  await choose("brand.md","Updated brand");
  form.querySelector("[data-memory-undo-file]").click();
  const leave=vi.fn();
  form.dispatchEvent(new form.ownerDocument.defaultView.CustomEvent("startupbot:leave-profile",{detail:leave,cancelable:true}));
  expect(leave).toHaveBeenCalledTimes(approved ? 0 : 1);
  expect(Boolean(document.querySelector("[data-discard]"))).toBe(approved);
  expect(saves).toEqual([]);
});

it("rejects a mismatched manual image kind before upload and accepts a corrected document kind",async()=>{
  const {form,choose,write,saves,parts}=await editor();
  await choose("terms.txt","Terms");
  write("kind","image");
  form.requestSubmit();
  await vi.waitFor(()=>expect(form.closest("[inert]")).toBeNull());
  expect(form.querySelector('p[role="status"]').textContent).toContain(companyText("en")("memory_image"));
  expect(parts).toHaveLength(0);
  expect(saves).toHaveLength(0);
  write("kind","license");
  form.requestSubmit();
  await vi.waitFor(()=>expect(saves).toHaveLength(1));
  expect(saves[0]).toMatchObject({item:{kind:"license",note:"Terms"},file:{name:"terms.txt"}});
});

it("keeps a document draft editable until a required file is present",async()=>{
  const {form,field,choose,write,saves}=await editor();
  write("title","Terms");
  write("noteText","Review");
  write("kind","file");
  form.requestSubmit();
  expect(form.querySelector('p[role="status"]').textContent).toBe(companyText("en")("memoryUpload"));
  expect(saves).toHaveLength(0);
  await choose("terms.txt","Full text");
  expect(field("noteText").value).toBe("Review");
  form.requestSubmit();
  await vi.waitFor(()=>expect(saves).toHaveLength(1));
  expect(saves[0]).toMatchObject({item:{title:"Terms",kind:"file",note:"Review"},file:{name:"terms.txt"}});
});

it("keeps the replacement available for review when the receipt still describes the old file",async()=>{
  const prior={key:"contract",revision:3,title:"Contract",note:"Owner review",approved:true,kind:"file",
    location:"",companyIds:["studio"],workIds:[],file:{name:"old.txt",type:"text/plain",size:90}};
  const {form,choose,saves,field}=await editor(prior,item=>({...item,file:prior.file}));
  await choose("new.txt","Updated");
  form.requestSubmit();
  await vi.waitFor(()=>expect(document.querySelector("#opcStatus button")).toBeTruthy());
  expect(form.isConnected).toBe(true);
  expect(field("file").files[0].name).toBe("new.txt");
  expect(form.querySelector('button[type="submit"]').disabled).toBe(true);
  expect(saves).toHaveLength(1);
});

it.each(["added","11111111-1111-1111-8111-111111111111","11111111-1111-4111-1111-111111111111"])(
  "does not confirm a new source when the assigned key cannot be read back (%s)",async key=>{
    const {form,choose,saves,field}=await editor(undefined,item=>({...item,key}));
    await choose("reference.txt","Private notes");
    form.requestSubmit();
    await vi.waitFor(()=>expect(document.querySelector("#opcContent").inert).toBe(false));
    expect(form.isConnected).toBe(true);
    expect(field("noteText").value).toBe("Private notes");
    expect(document.querySelector("#opcStatus button")).toBeTruthy();
    expect(form.querySelector('button[type="submit"]').disabled).toBe(true);
    expect(saves).toHaveLength(1);
  }
);
