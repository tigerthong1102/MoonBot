import {randomUUID} from "node:crypto";
const id=v=>typeof v==="string"&&/^[\w-]{1,128}$/.test(v);
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const digest=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const prefix="startupbot:page-review-";
/** Trusted local native consent; no renderer IPC and no publication. */
export function createPublicationReviewOwner({current,streams,show,t,onInvalidate=()=>{},now=Date.now}){
  let epoch=randomUUID(),identity,active,proofs=0;
  const invalidate=()=>{identity=undefined;epoch=randomUUID();active?.abort();try{onInvalidate();}catch{} };
  const context=proc=>{
    const c=current(proc);if(!c||typeof c.key!=="string"||!c.key||!c.window||c.window.isDestroyed()||c.window.webContents.isLoadingMainFrame()){if(identity!==undefined)invalidate();return null;}
    if(identity!==c.key){invalidate();identity=c.key;}return {window:c.window,scope:epoch};
  };
  const proof=async proc=>{
    const a=context(proc);if(!a||proofs>=8)return null;proofs++;
    try{const list=await streams(),b=context(proc);return list&&b?.scope===a.scope&&b.window===a.window?{scope:b.scope,streams:list}:null;}
    catch{return null;}finally{proofs--;}
  };
  const receive=(proc,msg)=>{
    if(typeof msg?.type!=="string"||!msg.type.startsWith(prefix)||!uuid(msg.id))return false;
    const reply=value=>{try{proc.postMessage({type:msg.type+"-result",id:msg.id,...value});}catch{}};
    if(msg.type===prefix+"proof"){void proof(proc).then(facts=>reply({facts})).catch(()=>reply({facts:null}));return true;}
    if(msg.type!==prefix+"confirm")return false;
    if(msg.cancel===true){if(active?.proc===proc&&active?.id===msg.id)active.abort();return true;}
    const {payload}=msg,c=context(proc),f=payload?.card,grant=payload?.operation==="grant"||payload?.operation==="grant-private",publishing=payload?.operation==="grant-private"||payload?.operation==="publish-private";
    const valid=payload&&(grant||payload.operation==="review"||payload.operation==="publish-private")&&id(payload.device)&&uuid(payload.scope)&&uuid(payload.stream)&&
      (grant?f===undefined:f&&uuid(f.id)&&id(f.thread)&&id(f.message)&&id(f.bot)&&f.device===payload.device&&digest(f.doc)&&digest(f.manifest)&&Number.isSafeInteger(f.rev)&&f.rev>=0&&typeof f.title==="string"&&f.title.trim()&&[...f.title].length<=80&&!/[\p{Cc}\p{Cf}]/u.test(f.title)&&Number.isSafeInteger(f.bytes)&&f.bytes>0&&f.bytes<=1048576&&(publishing?f.visibility==="owner":["owner","public"].includes(f.visibility))&&Number.isSafeInteger(f.expiresAt)&&f.expiresAt>now());
    if(active||!valid||!c||c.scope!==payload.scope||!c.window.isVisible()||c.window.isMinimized()||!c.window.isFocused()){reply({approved:false});return true;}
    const controller=new AbortController(),{signal}=controller,abort=()=>controller.abort();active={proc,id:msg.id,abort};
    const events=[[proc,"exit"],[c.window,"closed"],[c.window.webContents,"did-start-navigation"]];
    for(const [target,event] of events)target.once(event,abort);const timer=setTimeout(abort,90000);
    const verify=async()=>{const facts=await proof(proc);return !signal.aborted&&facts?.scope===payload.scope&&facts.streams.some(r=>r.device===payload.device&&r.epoch===payload.stream)&&(grant||f.expiresAt>now());};
    void(async()=>{
      if(!await verify())return false;
      const lines=grant?[payload.device]:[f.title,t(f.visibility==="public"?"pageReview.public":"pageReview.owner"),t("pageReview.version",{n:f.rev}),f.bot+" / "+f.thread+" / "+f.message,"Doc: "+f.doc,"Manifest: "+f.manifest,String(f.bytes)+" B",payload.device];
      const prompt = publishing ? (grant ? "privatePublish.grantNote" : "privatePublish.confirmNote")
        : (grant ? "pageReview.grantNote" : "pageReview.reviewNote");
      const action = publishing ? (grant ? "privatePublish.grant" : "privatePublish.publish")
        : (grant ? "pageReview.grant" : "pageReview.mark");
      const result = await show(c.window, {
        signal, message: t(prompt), detail: lines.join("\n"), buttons: [t("native.common.cancel"), t(action)],
      });
      return result?.response===1&&await verify();
    })().then(approved=>reply({approved}),()=>reply({approved:false})).finally(()=>{clearTimeout(timer);for(const [target,event] of events)target.removeListener(event,abort);if(active?.proc===proc&&active?.id===msg.id)active=undefined;});
    return true;
  };
  return {receive,invalidate};
}
