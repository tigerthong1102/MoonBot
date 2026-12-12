import {installCompany} from "../apps/ai-pilot/opc-ui.js";
import {companyText} from "../apps/ai-pilot/opc-copy.js";

const locale = new URL(location.href).searchParams.get("lang") === "vi" ? "vi" : "en";
const t = companyText(locale);
const el = id => document.getElementById(id);
document.documentElement.lang = locale;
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
