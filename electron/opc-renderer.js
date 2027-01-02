import {reading} from "./opc-reading.js";
import registry from "../shared/localization/registry.json" with {type:"json"};
import languageNames from "../shared/app-language-names.json" with {type:"json"};
import {catalogLanguage} from "../cloudflare/control-plane/inbox/public/catalog-i18n.js";
import {companySelect} from "./opc-select.js";
import {goalView,goalText,setGoalLabels,localModelPicker} from "./opc-goal-view.js";
import {installCompany} from "../apps/ai-pilot/opc-ui.js";

const direction = code => registry.find(row => row.id === code)?.dir ?? "ltr";
const params = new URL(location.href).searchParams;
const el = id => document.getElementById(id);
const root = document.documentElement;
root.lang = catalogLanguage(params.get("lang"),languageNames);
root.dir = direction(root.lang);
root.dataset.skin = params.get("skin");
el("loadError").textContent = params.get("error");
setGoalLabels(await window.company.run({action:"kenLabels",locale:root.lang}));
const styles = document.createElement("link");
styles.rel = "stylesheet";
styles.href = params.get("css");
if (params.has("css")) document.head.insertBefore(styles, document.querySelector("link"));
el("loadError").hidden = true;
profileGate(root.lang,workspace);

function workspace(locale,sample) {
  el("opc").lang = el("location").lang = locale;
  el("opc").dir = el("location").dir = direction(locale);
  const t = key=>goalText(locale,"kenGoal.company."+key);
  document.title = t("title") + " · StartupBot";
  el("location").textContent = sample ? t("localNote") : t("privateNote");
  async function api(_path,body) {
    const result = await window.company.run(body);
    if (result.error) {
      const status=result.error.startsWith("opc_") ? 409 : 500;
      throw Object.assign(new Error(), {code:result.error,status});
    }
    return {json:async () => result.data};
  }
  const reset = installCompany({el,api,locale,languageNames,companySelect,owner:()=>"desktop",localOnly:true,privateProfile:!sample,goalView,goalText,localModelPicker,reading});
  if (typeof window.company?.run !== "function") throw new Error("Local company preview unavailable");
  reset("pilot");
  el("loadError").hidden = true;
  el("opc").open = true;
}

function profileGate(locale,show) {
  const t=key=>goalText(locale,"kenGoal.company."+key);
  const gate=document.createElement("section");
  const labels=new Map();
  function add(tag,key) {
    const node=document.createElement(tag);
    if (key) {
      const text=document.createTextNode(t(key));
      labels.set(text,key);
      node.append(text);
    }
    gate.append(node);
    return node;
  }
  const field=(key,type)=>{
    const label=add("label",key);
    const input=document.createElement("input");
    input.type=type;
    input.autocomplete="off";
    input.spellcheck=false;
    label.append(input);
    return input;
  };
  add("h1","storage");
  const language=companySelect(goalText(locale,"kenGoal.profileLanguage"),
    Object.entries(languageNames).map(([value,label])=>({value,label})),locale);
  gate.append(language);
  add("p","prompt");
  add("p","privacy");
  const name=field("profile","text");
  const password=field("password","password");
  const confirm=field("confirm","password");
  const error=add("p","");
  error.setAttribute("role","alert");
  let changing;
  async function selectLanguage(selected) {
    error.textContent="";
    try {
      const pack=await window.company.run({action:"kenLabels",locale:selected});
      if (language.value!==selected) return;
      setGoalLabels(pack);
      locale=selected;
      root.lang=locale;
      root.dir=direction(locale);
      language.setLabel(goalText(locale,"kenGoal.profileLanguage"));
      for (const [text,key] of labels) text.data=t(key);
    } catch {
      if (language.value===selected) error.textContent=params.get("error");
    }
  }
  language.addEventListener("change",event=>{changing=selectLanguage(event.target.value);});
  function option(text,create,sample=false,restore=false) {
    const button=add("button",text);
    button.className="ui-button";
    button.onclick=async()=>{
      if (gate.inert) return;
      gate.inert=true;
      await changing;
      if (locale!==language.value || (create && password.value!==confirm.value)) {
        error.textContent=locale!==language.value?params.get("error"):t("mismatch");
        gate.inert=false;
        return;
      }
      const body=sample ? {action:"unlock",sample:true} :
        {action:"unlock",create,name:name.value,passphrase:password.value};
      password.value=confirm.value="";
      try {
        if (restore) {
          const file=backup.files[0];
          if (!file || file.size>24000000) throw Error();
          body.backup=await file.text();
        }
        const result=await window.company.run(body);
        if (!result.data?.unlocked) throw Error();
        gate.remove();
        const lock=document.createElement("button");
        lock.className="ui-button";
        lock.textContent=t("lock");
        lock.onclick=()=>window.close();
        const header=document.querySelector("header");
        header.append(lock);
        if (!sample) {
          const save=document.createElement("button");
          save.className="ui-button";
          save.textContent=t("backup");
          save.onclick=async()=>{
            const result=await window.company.run({action:"backup"});
            if (!result.data) {
              el("opcStatus").textContent=t("reopen");
              return;
            }
            const link=document.createElement("a");
            link.download="startupbot-private.json";
            link.href=URL.createObjectURL(new Blob([result.data],{type:"application/json"}));
            link.click();
            setTimeout(()=>URL.revokeObjectURL(link.href),1000);
          };
          header.append(save);
        }
        show(locale,sample);
      } catch {
        error.textContent=t("failure");
      } finally { gate.inert=false; }
    };
  }
  option("unlock",false);
  option("create",true);
  const section=add("details","");
  const summary=add("summary","restore");
  const note=add("p","warning");
  const backup=field("backup","file");
  option("recover",true,false,true);
  section.append(summary,note,backup.parentElement,gate.lastElementChild);
  add("p","introLocal");
  option("sample",false,true);
  el("opc").before(gate);
}
