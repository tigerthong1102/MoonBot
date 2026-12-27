import editions from "../../shared/friend-invites/invitations.json" with {type:"json"};
import logout from "./referral-logout.json" with {type:"json"};
import factors from "./referral-factor.json" with {type:"json"};
import teams from "./referral-team.json" with {type:"json"};
import {accountPage} from "./web.ts";
import {controlScript,controlStyles} from "./referral-controls.ts";
import rules from "./referral-permissions.json" with {type:"json"};

type Portal={id:string;user:{id:string;email:string};admin:boolean;showStaff?:boolean;linked?:boolean;protectedAccount:boolean;lang:string};

// No credential is serialized into the response. The browser session ID binds
// the tab to the existing HttpOnly login. Only the elevated tab holds the proof.
export function portalPage(view:Portal) {
  const edition=editions.find(row=>row.id===view.lang) ?? editions.find(row=>row.id==="en")!;
  const language=edition.id as keyof typeof factors;
  const prompt=view.admin ? {text:factors[language],title:teams[language].all,
    close:edition.strings.close,tag:edition.tag,dir:edition.dir} : undefined;
  const staffLink=view.showStaff && !view.admin ? {path:"/admin/referrals"+(language==="en" ? "" : "?lang="+encodeURIComponent(language))} : undefined;
  const signOut=view.linked ? logout[language] : undefined;
  const config=JSON.stringify({...view,lang:edition.id,prompt,staffLink,signOut}).replaceAll("<","\\u003c");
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
function monitorPortal() {
  let pending=false;
  const idle=()=>{ if (staffConsole && Date.now()-last>=180000) exitPortal(); };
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
  let generation=0;
  async function revalidate() {
    idle();
    if (stopped || (staffConsole && !staffProof)) return;
    if (document.hidden) {
      generation++;
      document.body.hidden=true;
      return;
    }
    if (refreshing) return;
    refreshing=true;
    const requested=generation;
    try {
      const check=await api("/v1/referrals",{action:"check",account:portal.user.id},false);
      if (check.ok!==true) return exitPortal();
      if (!stopped && !document.hidden && requested===generation) document.body.hidden=false;
    } catch { exitPortal(); }
    finally {
      refreshing=false;
      if (!stopped && !document.hidden && requested!==generation) void revalidate();
    }
  }
  if (staffConsole) {
    for (const event of ["pointerdown","keydown","wheel"])
      window.addEventListener(event,interaction,{passive:true});
    setInterval(idle,5000);
  }
  window.addEventListener("focus",revalidate);
  document.addEventListener("visibilitychange",revalidate);
  setInterval(revalidate,staffConsole ? 30000 : 60000);
  if (document.hidden) void revalidate();
}
function openPortal() {
  if (portal.staffLink) {
    location.replace(portal.staffLink.path);
    return;
  }
  window.addEventListener("pagehide",()=>exitPortal(false));
  window.addEventListener("pageshow",e=>{if(e.persisted) location.reload();});
  user=portal.user;
  security={twoFactorEnabled:portal.protectedAccount};
  if (!staffConsole) { monitorPortal(); return go("referrals"); }
  go("challengeTotp");
}
function renderStaffPrompt(panel) {
  const {title,text,tag,dir,close}=portal.prompt;
  document.documentElement.lang=tag;
  document.title=title+" · StartupBot";
  heading.parentElement.dir=dir;
  heading.textContent=title;
  subtitle.dir="ltr";
  subtitle.textContent=user.email;
  panel.dir=dir;
  note(panel,text[0]);
  const [f,end]=form(text[1],d=>unlock(d.code));
  field(f,"2FA","code","text",{autocomplete:"one-time-code",inputmode:"numeric",pattern:"[0-9]{6}",maxlength:"6",dir:"ltr"});
  finish(panel,f,end);
  links(panel,[[close,()=>exitPortal()],...(portal.signOut ? [[portal.signOut,signOutLinked]] : [])]);
}
async function signOutLinked() {
  try {
    const response=await fetch("/referrals",{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      headers:{"x-startupbot-session":portal.id,"x-startupbot-web":"1","content-type":"application/json"},
      body:JSON.stringify({action:"logout",account:portal.user.id})});
    if (!response.ok) throw Error();
    staffProof="";
    exitPortal();
  } catch {
    showError(Error(t("Could not sign out. Try again.","Không thể đăng xuất. Hãy thử lại.")));
  }
}
async function unlock(code) {
  const response=await api("/v1/referrals",{action:"unlock",code});
  if (!response.proof) throw Error(portal.prompt.text[2]);
  staffProof=response.proof;
  last=Date.now();
  monitorPortal();
  go("referrals");
}
`;
