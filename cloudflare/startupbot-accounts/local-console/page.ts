import { accountPage } from "../web.ts";
import { controlScript, controlStyles } from "../referral-controls.ts";
import rules from "../referral-permissions.json" with {type:"json"};

// Only the Mac launcher imports this extension. The bootstrap value is consumed
// by the first request, then replaced with an in-memory tab credential.
export function consolePage() {
  return accountPage({styles:controlStyles,script:controlScript + `
const permissionRules = ${JSON.stringify(rules)};
const localConsole = (() => {
  let proof = invitation.get("launch") || "";
  invitation.delete("launch");
  let stopped=false, last=Date.now();
  function exit() {
    if (stopped) return;
    stopped=true;
    viewEpoch++;
    const headers={"X-Console-Session":proof, "X-StartupBot-Web":"1"};
    proof="";
    user=null;
    document.body.replaceChildren();
    document.title="StartupBot";
    void fetch("/api/auth/sign-out",{method:"POST",headers,credentials:"omit",
      redirect:"error",keepalive:true,signal:AbortSignal.timeout(10000)})
      .catch(()=>{}).finally(()=>location.replace("about:blank"));
  }
  function check() {
    if (Date.now()-last >= 180000) exit();
  }
  let refreshing=false;
  async function revalidate() {
    check();
    if (!user || stopped || refreshing || document.hidden) return;
    refreshing=true;
    try { await api("/api/auth/security",undefined,false); }
    catch { exit(); }
    finally { refreshing=false; }
  }
  if (proof) {
    let pending=false;
    function interaction(event) {
      check();
      if (stopped || !user || !event.isTrusted) return;
      last=Date.now();
      if (pending) return;
      pending=true;
      setTimeout(()=>{
        pending=false;
        if (!stopped && user) void api("/activity",{},false).catch(exit);
      },2000);
    }
    for (const event of ["pointerdown","keydown","wheel"])
      window.addEventListener(event,interaction,{passive:true});
    window.addEventListener("pagehide",exit);
    window.addEventListener("focus",revalidate);
    document.addEventListener("visibilitychange",revalidate);
    setInterval(revalidate,30000);
    setInterval(check,5000);
  }
  return {
    exit,
    headers:()=>({"X-Console-Session":proof}),
    received(response) {
      const next=response.headers.get("X-Console-Session");
      if (next && !stopped) proof=next;
      if (!user && response.ok) last=Date.now();
      if (response.status===404 || response.status===410) exit();
    }
  };
})();
`});
}
