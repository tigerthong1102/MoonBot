import {Window} from "happy-dom";
import {afterEach,expect,it,vi} from "vitest";
import nativeText from "./native-text.cjs";
import languages from "../shared/app-language-names.json" with {type:"json"};

vi.mock("./opc-select.js",()=>({
  companySelect(label,options,value) {
    const picker=document.createElement("select");
    picker.setLabel=text=>picker.setAttribute("aria-label",text);
    picker.setLabel(label);
    for (const choice of options) {
      const entry=document.createElement("option");
      entry.textContent=choice.label;
      entry.value=choice.value;
      picker.append(entry);
    }
    picker.value=value;
    return picker;
  },
}));

afterEach(()=>vi.unstubAllGlobals());

it("keeps private inputs and ignores out-of-order translations when switching profile language",async()=>{
  const page=new Window({url:"https://example.test/?lang=zh-Hans-TW&error=Unavailable"});
  vi.stubGlobal("window",page);
  vi.stubGlobal("document",page.document);
  vi.stubGlobal("location",page.location);
  document.body.innerHTML='<p id="loadError"></p><details id="opc"></details>';
  const late=Promise.withResolvers();
  page.company={run:vi.fn(({action,locale})=>{
    expect(action).toBe("kenLabels");
    return locale==="ja" ? late.promise : nativeText.kenLabels(locale);
  })};
  await import("./opc-renderer.js");
  const picker=document.querySelector("select");
  expect(picker.value).toBe("zh");
  expect([...picker.options].map(option=>option.value)).toEqual(Object.keys(languages));
  const fields=[...document.querySelectorAll("input")].filter(field=>field.type!=="file");
  fields.forEach((field,i)=>{field.value="input-"+i;});
  const choose=tag=>{
    picker.value=tag;
    picker.dispatchEvent(new page.Event("change",{bubbles:true}));
  };
  choose("ja");
  choose("fa");
  await vi.waitFor(()=>expect(document.documentElement.dir).toBe("rtl"));
  late.resolve(nativeText.kenLabels("ja"));
  await late.promise;
  expect(document.documentElement.lang).toBe("fa");
  expect(document.querySelector("h1").textContent).toBe(nativeText.kenLabels("fa").fa["kenGoal.company.storage"]);
  choose("vi");
  await vi.waitFor(()=>expect(document.documentElement.dir).toBe("ltr"));
  expect(picker.getAttribute("aria-label")).toBe("Ngôn ngữ công ty");
  expect(document.querySelector("h1").textContent).toBe("Công ty trên máy này");
  expect(fields.every((field,i)=>field.isConnected && field.value==="input-"+i)).toBe(true);
  expect(page.company.run.mock.calls.every(([body])=>Object.keys(body).sort().join()==="action,locale")).toBe(true);
});

it.each(Object.keys(languages))("shows the private retention notice before approving a profile edit in %s",async locale=>{
  const {installCompany}=await import("../apps/ai-pilot/opc-ui.js");
  const {goalText,setGoalLabels}=await import("./opc-goal-view.js");
  const labels=nativeText.kenLabels(locale);
  setGoalLabels(labels);
  const t=key=>labels[locale]["kenGoal.company."+key];
  vi.stubGlobal("document",new Window().document);
  document.body.innerHTML='<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const el=id=>document.getElementById(id);
  const panel=el("opc");
  const profile={locale,name:"Studio",stage:"existing",template:"agency",goal:"Test",source:"File",product:"Posters",audience:"Artists"};
  const api=async (_path,body)=>Response.json(body.action==="list"?{companies:[{id:"one",name:profile.name}]}:{
    id:"one",revision:1,profile,history:[],tasks:[],
  });
  installCompany({el,api,locale,goalText,owner:()=>"desktop",localOnly:true,privateProfile:true})("pilot");
  panel.open=true;
  panel.ontoggle();
  for (const text of [profile.name,t("edit"),t("preview")]) {
    const find=()=>Array.from(panel.querySelectorAll("button")).find(b=>b.textContent===text);
    await vi.waitFor(()=>expect(find()).toBeTruthy());
    find().click();
  }
  expect(panel.textContent).toContain(t("replacePrivate"));
  expect(panel.textContent).not.toContain(t("replace"));
});
