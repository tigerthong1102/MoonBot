export function installDeletion({el,t,api,action,status,signedOut,channel}) {
  let generation=0,lookupGeneration=0;
  const panel=el("deletionPanel"), form=el("deletionForm"), token=el("deletionToken");
  let saved;
  function resetForm() {
    saved=undefined;
    el("receiptSave").hidden=false;
    token.hidden=false;
    el("deletionVerify").hidden=true;
    generation++;
    form.reset();
    el("deletionCancel").disabled=false;
    form.hidden=true;
    token.value="";
    el("deletionStart").hidden=false;
    panel.open=false;
  }
  function clear() {
    resetForm();
    lookupGeneration++;
    el("receiptLookup").value="";
    el("receiptResult").textContent="";
    panel.open=false;
  }
  window.addEventListener("pagehide",clear);
  panel.ontoggle=()=>{if(!panel.open && !el("deletionCancel").disabled) resetForm();};
  el("deletionCancel").onclick=resetForm;
  el("receiptSave").onclick=()=>{
    saved=token.value;
    token.value="";
    token.hidden=true;
    el("receiptSave").hidden=true;
    el("deletionVerify").hidden=false;
    el("receiptRepeat").focus();
  };
  el("deletionStart").onclick=()=>action(async()=>{
    const epoch=++generation;
    const result=await (await api("account-deletion/start",{})).json();
    if(epoch!==generation || !panel.open) return;
    token.value=result.receipt;
    form.hidden=false;
    el("deletionStart").hidden=true;
  });
  function display(result) {
    if(result.state!=="external_review_required") throw Error(t("error"));
    el("receiptPanel").open=true;
    el("receiptResult").textContent=t("deletionPending")+" "+result.id;
  }
  const lookup=async receipt=>(await api("account-deletion/receipt",{receipt})).json();
  el("receiptCheck").onclick=()=>action(async()=>{
    const epoch=++lookupGeneration;
    el("receiptResult").textContent="";
    const receipt=el("receiptLookup").value.trim();
    el("receiptLookup").value="";
    const result=await lookup(receipt);
    if(epoch===lookupGeneration) display(result);
  });
  form.onsubmit=event=>{
    event.preventDefault();
    if(!form.reportValidity() || !saved || !panel.open) return;
    if(el("receiptRepeat").value.trim()!==saved) return status(t("receiptMismatch"));
    const receipt=saved, otp=el("deletionOtp").value, epoch=generation;
    action(async()=>{
      el("deletionCancel").disabled=true;
      let result;
      try {
        result=await (await api("account-deletion/confirm",{receipt,otp,confirm:"erase-personal-gateway-data-and-request-account-review"})).json();
      } catch (error) {
        if(epoch!==generation) return;
        if(error?.code==="deletion_usage_pending") {
          resetForm();
          status(t("deletion_usage_pending"));
          return;
        }
        try {result=await lookup(receipt);}
        catch {el("deletionCancel").disabled=false; status(t("deletionUnknown")); return;}
      }
      if(epoch!==generation) return;
      signedOut();
      channel?.postMessage("changed");
      display(result);
    });
  };
  return clear;
}
