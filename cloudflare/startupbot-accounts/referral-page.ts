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
  const prompt=view.admin ? {text:factors[language].slice(0,4),title:teams[language].all,
    close:edition.strings.close,tag:edition.tag,dir:edition.dir,
    email:factors[language][4],factor:factors[language][5],send:edition.strings.send} : undefined;
  const staffLink=view.showStaff && !view.admin ? {path:"/admin/ref"+(language==="en" ? "" : "?lang="+encodeURIComponent(language))} : undefined;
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
const tabKey="startupbot.referrals.tab."+portal.id;
function exitPortal(navigate=true) {
  if (stopped) return;
  stopped=true;
  viewEpoch++;
  // pagehide also fires on reload and address-bar navigation. Only an
  // explicit exit revokes the grant. Closing the tab loses its handle.
  if (navigate && staffConsole) {
    try { sessionStorage.removeItem(tabKey); } catch {}
  }
  if (navigate && staffProof) void fetch(location.pathname,{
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
async function openPortal() {
  if (portal.staffLink) {
    location.replace(portal.staffLink.path);
    return;
  }
  window.addEventListener("pagehide",()=>exitPortal(false));
  window.addEventListener("pageshow",e=>{if(e.persisted) location.reload();});
  user=portal.user;
  security={twoFactorEnabled:portal.protectedAccount};
  if (!staffConsole) { monitorPortal(); return go("referrals"); }
  if (location.pathname!=="/admin/ref") history.replaceState(null,"","/admin/ref"+location.search);
  let handle;
  try { handle=sessionStorage.getItem(tabKey); } catch {}
  if (handle) {
    try {
      const resumed=await api("/v1/referrals",{action:"resume",handle});
      if (resumed.proof) return acceptStaff(resumed);
      try { sessionStorage.removeItem(tabKey); } catch {}
    } catch { return exitPortal(); }
  }
  if (portal.linked) {
    try {
      const result=await api("/v1/referrals",{action:"enter"});
      if (result.proof) return acceptStaff(result);
    } catch { return exitPortal(); }
  }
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
  let challengeId="",until=0;
  const [f,end]=form(text[1],async d=>{
    if (!challengeId || Date.now()>=until) return;
    acceptStaff(await api("/v1/referrals",{action:"unlock",challengeId,otp:d.otp,code:d.code}));
  });
  const send=actionButton(portal.prompt.send,async()=>{
    const reply=await api("/v1/referrals",{action:"sendCode",lang:portal.lang});
    challengeId=reply.challengeId;
    until=Date.now()+reply.expiresIn;
    reset();
  },"secondary staff-send");
  const reset=staffFields(f,portal.prompt.email,portal.prompt.factor,()=>until,send);
  finish(panel,f,end);
  reset();
  links(panel,[[close,()=>exitPortal()],...(portal.signOut ? [[portal.signOut,signOutLinked]] : [])]);
}
async function signOutLinked() {
  try {
    const response=await fetch(location.pathname,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",
      headers:{"x-startupbot-session":portal.id,"x-startupbot-web":"1","content-type":"application/json"},
      body:JSON.stringify({action:"logout",account:portal.user.id})});
    if (!response.ok) throw Error();
    staffProof="";
    exitPortal();
  } catch {
    showError(Error(t("Could not sign out. Try again.","Không thể đăng xuất. Hãy thử lại.")));
  }
}
function acceptStaff(response) {
  if (!response.proof) throw Error(portal.prompt.text[2]);
  staffProof=response.proof;
  try {
    if (response.handle) sessionStorage.setItem(tabKey,response.handle);
    else sessionStorage.removeItem(tabKey);
  } catch {}
  last=Date.now();
  monitorPortal();
  go("referrals");
}
`;
