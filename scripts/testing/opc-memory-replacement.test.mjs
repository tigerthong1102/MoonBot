import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";

afterEach(()=>vi.unstubAllGlobals());

async function editor() {
  const window=new Window();
  vi.stubGlobal("document",window.document);
  document.body.innerHTML='<details open><details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details></details>';
  const el=id=>document.getElementById(id);
  const id="studio",companies=[{id,name:"Studio",work:[]}],t=companyText("en"),panel=el("opc");
  const saves=[];
  const api=async (_,body)=>{
    if (body.action==="list") return Response.json({companies});
    if (body.action==="read") return Response.json({id,revision:1,profile:{name:"Studio",goal:"Test",source:"File"},
      history:[],tasks:[],registrationAvailable:true});
    if (body.action==="memoryList") return Response.json({id,companies,items:[]});
    if (body.action==="memoryPart") return Response.json(body);
    if (body.action==="memorySave") {
      saves.push(body);
      return Response.json({key:"added",revision:1});
    }
    throw Error(body.action);
  };
  const setup=installCompany({el,api,locale:"en",owner:()=>"alice"});
  setup("profiles");
  panel.open=true;
  panel.ontoggle();
  for (const label of ["Studio",t("memoryLibrary"),t("memoryAdd")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(b=>b.textContent===label);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  }
  const form=panel.querySelector("[data-memory-editor]");
  const field=name=>form.querySelector('[name="'+name+'"]');
  const choose=async (name,contents)=>{
    const file=field("file");
    Object.defineProperty(file,"files",{configurable:true,value:name?[new File([contents],name)]:[]});
    await file.onchange();
  };
  const write=(name,value)=>{
    const control=field(name);
    control.value=value;
    control.dispatchEvent(new window.Event("input",{bubbles:true}));
  };
  return {form,field,choose,write,saves};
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
  expect(saves[0]).toMatchObject({item:{title:"B.txt",note:"second",approved:false},file:{name:"B.txt"}});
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
