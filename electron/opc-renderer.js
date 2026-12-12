import {installCompany} from "../apps/ai-pilot/opc-ui.js";
import {companyText} from "../apps/ai-pilot/opc-copy.js";

const params = new URL(location.href).searchParams;
const el = id => document.getElementById(id);
const root = document.documentElement;
root.lang = params.get("lang");
root.dir = root.lang === "fa" ? "rtl" : "ltr";
root.dataset.skin = params.get("skin");
el("loadError").textContent = params.get("error");
const styles = document.createElement("link");
styles.rel = "stylesheet";
styles.href = params.get("css");
if (params.has("css")) document.head.insertBefore(styles, document.querySelector("link"));
if (root.lang === "vi" || root.lang === "en") {
  preview(root.lang);
} else {
  el("heading").textContent = params.get("heading");
  el("prompt").textContent = params.get("prompt");
  el("choice").hidden = false;
  el("loadError").hidden = true;
  for (const button of el("choice").querySelectorAll("button")) {
    button.onclick = () => preview(button.lang);
  }
}

function preview(locale) {
  el("choice").remove();
  el("loadError").hidden = false;
  el("opc").lang = el("location").lang = locale;
  el("opc").dir = el("location").dir = "ltr";
  const t = companyText(locale);
  document.title = t("title") + " · StartupBot";
  el("location").textContent = t("localNote");
  async function api(_path,body) {
    const result = await window.company.run(body);
    if (result.error) throw Object.assign(new Error(), {code:result.error});
    return {json:async () => result.data};
  }
  const reset = installCompany({el,api,locale,owner:()=>"desktop",localOnly:true});
  if (typeof window.company?.run !== "function") throw new Error("Local company preview unavailable");
  reset("pilot");
  el("loadError").hidden = true;
  el("opc").open = true;
}
