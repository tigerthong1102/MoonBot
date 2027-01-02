import {chatBinding} from './chat-binding.mjs';
// A plan is always checked against the immutable user ID in the paid order.
import {checkHistory,draftBytes,paidDefault,replyInfo} from '../../apps/ai-pilot/commercial/pass-chat.mjs';
import {fileEnvelopeBytes,planFiles} from '../../apps/ai-pilot/commercial/plan-files.mjs';
const app='https://app.startupbot.ai';
const inactive=()=>({ready:false});
export async function planForUser(stub,user,action,input,via){
 if(!user?.id||user.emailVerified!==true||!user?.email||!['status','draft'].includes(action))return inactive();
 if(action==='draft'){
   const {attachments,...rest}=input??{};
   if(Buffer.byteLength(JSON.stringify(rest))>draftBytes||Buffer.byteLength(JSON.stringify(input??{}))>fileEnvelopeBytes)throw Error('too_large');
   if(attachments!==undefined)planFiles(attachments);
 }
 // A client echoes the prior status binding to detect an account change. It
 // never proves ownership. The verified user and ledger still authorize every use.
 if(action==='draft'&&input?.chatScope!==undefined&&
    (typeof input.chatScope!=='string'||!/^[0-9a-f]{64}$/.test(input.chatScope)))throw Error('identity');
 // The Durable Object verifies the buyer, order, grant, model and key at dispatch.
 const fast=action==='draft'&&(input?.stream===true||input?.prepare===true);
 const s=fast?null:await stub.request('status',user,{});
 if(action==='status'&&s?.kind==='subscription'&&!s.ready&&(s.pending||s.review||s.paid)){
   // A verified payment awaiting updated terms may be viewed but never repurchased.
   // Keep the consent scope on the order page. Native receives a destination only.
   if(via==='native' && s.paid===false && s.pending===true && s.orderReview===true && s.review && s.plan)
     return {ready:false,resumePlan:s.plan};
   if(via==='native' && s.paid===false && s.pending===true && s.eligible===false &&
      !s.settling && !s.reconciling && !s.receiptReview && !s.renewalReview &&
      /^[0-9a-f]{64}$/.test(s.termsScope??'') && s.plan)
     return {ready:false,resumePlan:s.plan};
   if(via==='native' && s.paid===false && s.pending===true && !s.review && !s.retryAfter &&
      !s.settling && !s.reconciling && !s.receiptReview && !s.renewalReview &&
      s.eligible===true && s.resumePlan && s.resumePlan===s.plan)
     return {ready:false,resumePlan:s.plan};
   return {ready:false,paid:s.paid===true,pending:s.pending===true,review:s.review===true};
 }
 if(!fast&&(!s.ready||s.review||!s.paid||!['pass50','pro50','subscription'].includes(s.kind)||s.ends<=Date.now()))return inactive();
 const recurring=s?.kind==='subscription';
 if(recurring&&!s.periodTag)throw Error('identity');
 const chatScope=chatBinding(via,user.id,s?.periodTag);
 if(action==='draft'){
   if(!fast&&(recurring||input?.chatScope!==undefined)&&input?.chatScope!==chatScope)throw Error('identity');
   const {text,id,model}=input??{};
   if(typeof model!=='string'||!model.includes('/')||model.length>256)throw Error('invalid_model');
   if(input?.prepare===true){
     if(Object.keys(input).length!==2||typeof model!=='string'||model.length>256)throw Error('invalid_prepare');
     const started=await stub.request('prepare',user,{model});
     return {prepared:started.prepared===true};
   }
   if(typeof text!=='string'||!text.trim()||text.length>1000||typeof model!=='string'||model.length>256||(!fast&&!s.models.includes(model))||typeof id!=='string')throw Error('invalid_draft');
   const history=input.history??[];
   checkHistory(history);
   const request={text,id,model,history,chatVia:via,chatScope:input.chatScope,...(input.attachments!==undefined&&{attachments:input.attachments})};
   if(input.stream===true)return stub.streamReply(user,request);
   const d=await stub.request('draft',user,request);
   return {reply:d.reply,settling:d.settling===true,...replyInfo(d)};
 }
 const autoRenew = !recurring ? false : s.cancellationPending ? undefined : s.autoRenew ?? s.renew;
 const creditAvailable = recurring && s.creditAvailable === true && !s.exhausted &&
   !s.reconciling && !s.settling && !s.receiptReview && !s.pending;
 return {via,...(via!=='native'?{canPrepare:!recurring}:{}),...(via!=='native'||recurring?{chatScope}:{}),ready:true,...(typeof autoRenew==='boolean'?{autoRenew}:{}),attachments:s.attachments===true,images:!!s.imageModels?.length,imageModels:s.imageModels??[],plan:s.kind==='pro50'?'pro':s.kind==='subscription'?s.plan:'plus',email:s.email,ends:s.ends,next:s.next,remaining:s.remaining,
    // Never infer depletion from a rounded percentage or an outstanding hold.
    ...(via==='native' && (s.allowedTiers
      ? {allowedTiers:s.allowedTiers}
      : !recurring && s.pendingUpgrade && {pendingUpgrade:s.pendingUpgrade})),
    ...(via==='native' && recurring && autoRenew===true && s.upgradePending===true &&
      s.settling===true && s.reconciling===true && !s.receiptReview && !s.pending && !s.retryAfter &&
      typeof s.resumeUpgrade==='string' && Array.isArray(s.allowedTiers) &&
      s.allowedTiers.length===1 && s.allowedTiers[0]===s.resumeUpgrade && {resumeUpgrade:s.resumeUpgrade}),
    ...(creditAvailable && {creditAvailable:true}),
    exhausted:s.exhausted===true && s.creditAvailable!==true && s.remaining===0 && !s.reconciling && !s.settling && !s.receiptReview && !s.pending,
    reconciling:s.reconciling===true,settling:s.settling===true,receiptReview:s.receiptReview===true,models:s.models,directory:s.directory,defaultModel:s.defaultModel??paidDefault(s.models)};
}

// Same-site invite purchases can coexist with an anonymous workspace. No login, purchase,
// payment IDs, tokens, previous messages or raw keys are transferred to the app.
export async function purchasePlan(req,action,authenticate){
 const origin=req.headers.get('origin');
 const site=req.headers.get('sec-fetch-site');
 if(origin!==app||!['status','draft'].includes(action)||(site!==null&&site!=='same-site')||new URL(req.url).search)
   return new Response(null,{status:403});
 const headers={'Cache-Control':'private, no-store',Vary:'Origin','Access-Control-Allow-Origin':app,
  'Access-Control-Allow-Credentials':'true','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
 const reply=(v,status)=>Response.json(v,{status,headers});
 if(req.method==='OPTIONS'){
   if(req.headers.get('access-control-request-method')!=='POST'||req.headers.get('access-control-request-headers')?.toLowerCase()!=='content-type')
    return reply({},403);
   return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'}});
 }
 if(req.method!=='POST'||req.headers.get('content-type')!=='application/json')return reply({},403);
 try{
   const result=await authenticate(req,action);
   if(!result)return reply(inactive(),401);
   if(action==='draft'&&result instanceof Response&&result.headers.get('content-type')?.startsWith('application/x-ndjson'))
     return new Response(result.body,{headers:{...headers,'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'private, no-store, no-transform'}});
   if(action==='draft'&&typeof result.prepared==='boolean')return reply({prepared:result.prepared},200);
   return reply(result,action==='draft'&&!result.reply&&!result.truncated&&!result.settling?403:200);
 }catch(error){return error?.message==='too_large'?reply({error:'too_large'},413):reply({error:'temporarily_unavailable'},503)}
}
