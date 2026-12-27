import {accountPage} from "./web.ts";
import {controlScript,controlStyles} from "./referral-controls.ts";
import rules from "./referral-permissions.json" with {type:"json"};

type Portal={id:string;user:{id:string;email:string};admin:boolean;protectedAccount:boolean;lang:string};

// No credential is serialized into the response. The browser session ID binds
// the tab to the existing HttpOnly login. Only the elevated tab holds the proof.
export function portalPage(view:Portal) {
  const config=JSON.stringify(view).replaceAll("<","\\u003c");
  const staff=view.admin ? controlScript+"\nconst permissionRules="+JSON.stringify(rules)+";\n" : "";
  return accountPage({styles:view.admin ? controlStyles : "",script:
    "const portal="+config+";\n"+staff+portalScript});
}

const portalScript=String.raw`
const staffConsole=portal.admin;
const sessionHeaders=()=>({"x-startupbot-session":portal.id,...(staffProof && {"x-staff-session":staffProof})});
let staffProof="",stopped=false,last=Date.now(),refreshing=false;
function exitPortal(navigate=true) {
  if (stopped) return;
  stopped=true;
  viewEpoch++;
  if (staffProof) void fetch(location.pathname,{
    method:"POST",headers:{...sessionHeaders(),"X-StartupBot-Web":"1","Content-Type":"application/json"},
    body:JSON.stringify({action:"close"}),credentials:"same-origin",redirect:"error",keepalive:true
  }).catch(()=>{});
  staffProof="";
  user=null;
  document.body.replaceChildren();
  document.title="StartupBot";
  if (navigate) location.replace("/");
}
function monitorStaff() {
  let pending=false;
  const idle=()=>{ if (Date.now()-last>=180000) exitPortal(); };
  function interaction(event) {
    idle();
    if (stopped || !staffProof || !event.isTrusted) return;
    last=Date.now();
    if (pending) return;
    pending=true;
    setTimeout(()=>{
      pending=false;
      if (staffProof) void api("/v1/referrals",{action:"activity"},false).catch(()=>exitPortal());
    },2000);
  }
  async function revalidate() {
    idle();
    if (!staffProof || stopped || refreshing || document.hidden) return;
    refreshing=true;
    try { await api("/v1/referrals",{action:"check"},false); }
    catch { exitPortal(); }
    finally { refreshing=false; }
  }
  for (const event of ["pointerdown","keydown","wheel"])
    window.addEventListener(event,interaction,{passive:true});
  window.addEventListener("focus",revalidate);
  document.addEventListener("visibilitychange",revalidate);
  setInterval(revalidate,30000);
  setInterval(idle,5000);
}
function openPortal() {
  window.addEventListener("pagehide",()=>exitPortal(false));
  window.addEventListener("pageshow",e=>{if(e.persisted) location.reload();});
  user=portal.user;
  security={twoFactorEnabled:portal.protectedAccount};
  if (!staffConsole) return go("referrals");
  go("challengeTotp");
}
async function unlock(code) {
  const response=await api("/v1/referrals",{action:"unlock",code});
  if (!response.proof) throw Error(t("Try again.","Hãy thử lại."));
  staffProof=response.proof;
  last=Date.now();
  monitorStaff();
  go("referrals");
}
`;
