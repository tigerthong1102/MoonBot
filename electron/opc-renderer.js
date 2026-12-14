import languageNames from "../shared/app-language-names.json" with {type:"json"};
import {catalogLanguage} from "../cloudflare/control-plane/inbox/public/catalog-i18n.js";
import {companySelect} from "./opc-select.js";
import {goalView,goalText,setGoalLabels,localModelPicker} from "./opc-goal-view.js";
import {installCompany} from "../apps/ai-pilot/opc-ui.js";
import {companyText} from "../apps/ai-pilot/opc-copy.js";

const params = new URL(location.href).searchParams;
const el = id => document.getElementById(id);
const root = document.documentElement;
root.lang = catalogLanguage(params.get("lang"),languageNames);
root.dir = root.lang === "fa" ? "rtl" : "ltr";
root.dataset.skin = params.get("skin");
el("loadError").textContent = params.get("error");
// JSON module imports in this renderer are blocked by the offline window policy.
setGoalLabels(await window.company.run({action:"kenLabels",locale:root.lang}));
const styles = document.createElement("link");
styles.rel = "stylesheet";
styles.href = params.get("css");
if (params.has("css")) document.head.insertBefore(styles, document.querySelector("link"));
el("loadError").hidden = true;
profileGate(root.lang,workspace);

function workspace(locale,sample) {
  el("opc").lang = el("location").lang = locale;
  el("opc").dir = el("location").dir = locale==="fa"?"rtl":"ltr";
  const t = companyText(locale);
  document.title = t("title") + " · StartupBot";
  el("location").textContent = sample ? t("localNote") : t("privateNote");
  async function api(_path,body) {
    const result = await window.company.run(body);
    if (result.error) throw Object.assign(new Error(), {code:result.error});
    return {json:async () => result.data};
  }
  const reset = installCompany({el,api,locale,languageNames,companySelect,owner:()=>"desktop",localOnly:true,privateProfile:!sample,goalView,goalText,localModelPicker});
  if (typeof window.company?.run !== "function") throw new Error("Local company preview unavailable");
  reset("pilot");
  el("loadError").hidden = true;
  el("opc").open = true;
}

function profileGate(locale,show) {
  let vi=locale==="vi";
  const gate=document.createElement("section");
  function add(tag,text) {
    const node=document.createElement(tag);
    node.textContent=text;
    gate.append(node);
    return node;
  }
  const field=(title,type)=>{
    const label=add("label",title);
    const input=document.createElement("input");
    input.type=type;
    input.autocomplete="off";
    input.spellcheck=false;
    label.append(input);
    return input;
  };
  add("h1",vi?"Công ty trên máy này":"Company on this computer");
  const language=companySelect(goalText(locale,"kenGoal.profileLanguage"),
    Object.entries(languageNames).map(([value,label])=>({value,label})),locale);
  gate.append(language);
  add("p",params.get("prompt"));
  add("p",vi?"Hồ sơ riêng được mã hóa và không đồng bộ. Dùng lại tên và mật khẩu để mở. Không thể khôi phục mật khẩu bị mất.":"Private profiles are encrypted and stay on this computer. Reopen with the same name and password. Lost passwords cannot be recovered.");
  const name=field(vi?"Tên hồ sơ":"Profile name","text");
  const password=field(vi?"Mật khẩu riêng (ít nhất 12 ký tự)":"Profile password (at least 12 characters)","password");
  const confirm=field(vi?"Nhập lại khi tạo hồ sơ mới":"Confirm only for a new profile","password");
  const error=add("p","");
  error.setAttribute("role","alert");
  function option(text,create,sample=false,restore=false) {
    const button=add("button",text);
    button.className="ui-button";
    button.onclick=async()=>{
      if (gate.inert) return;
      if (create && password.value!==confirm.value) {
        error.textContent=vi?"Mật khẩu không khớp.":"Passwords do not match.";
        return;
      }
      gate.inert=true;
      const selected=language.value;
      const body=sample ? {action:"unlock",sample:true} :
        {action:"unlock",create,name:name.value,passphrase:password.value};
      password.value=confirm.value="";
      try {
        if (restore) {
          const file=backup.files[0];
          if (!file || file.size>24000000) throw Error();
          body.backup=await file.text();
        }
        if (selected!==locale)
          setGoalLabels(await window.company.run({action:"kenLabels",locale:selected}));
        const result=await window.company.run(body);
        if (!result.data?.unlocked) throw Error();
        vi=selected==="vi";
        root.lang=selected;
        root.dir=selected==="fa"?"rtl":"ltr";
        gate.remove();
        const lock=document.createElement("button");
        lock.className="ui-button";
        lock.textContent=vi?"Khóa và đóng":"Lock and close";
        lock.onclick=()=>window.close();
        const header=document.querySelector("header");
        header.append(lock);
        if (!sample) {
          const save=document.createElement("button");
          save.className="ui-button";
          save.textContent=vi?"Sao lưu mã hóa":"Encrypted backup";
          save.onclick=async()=>{
            const result=await window.company.run({action:"backup"});
            if (!result.data) {
              el("opcStatus").textContent=vi?"Mở lại hồ sơ trước khi sao lưu.":"Reopen the profile to back up.";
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
        show(selected,sample);
      } catch {
        error.textContent=vi?"Không mở được. Kiểm tra tên, mật khẩu và lựa chọn mở hoặc tạo.":"Could not open profile. Check the name, password and whether you chose open or create.";
      } finally { gate.inert=false; }
    };
  }
  option(vi?"Mở hồ sơ":"Unlock",false);
  option(vi?"Tạo hồ sơ riêng":"Create private profile",true);
  const section=add("details","");
  const summary=add("summary",vi?"Khôi phục bản sao":"Restore backup");
  const note=add("p",vi?"Chỉ dùng bản sao của bạn với tên và mật khẩu gốc. Không ghi đè. Dữ liệu cũ có thể đã bị thu hồi.":"Use your own backup with its original name and password. Existing profiles cannot be overwritten. Old copies may contain revoked material.");
  const backup=field(vi?"Bản sao mã hóa":"Encrypted backup","file");
  option(vi?"Khôi phục vào hồ sơ trống":"Restore into empty profile",true,false,true);
  section.append(summary,note,backup.parentElement,gate.lastElementChild);
  add("p",companyText(locale)("introLocal"));
  option(vi?"Mở dữ liệu mẫu dùng chung":"Open shared sample data",false,true);
  el("opc").before(gate);
}
