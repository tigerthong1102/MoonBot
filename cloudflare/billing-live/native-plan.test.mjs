import {nativePlan} from './native-plan.mjs';
import {fileEnvelopeBytes} from '../../apps/ai-pilot/commercial/plan-files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
test('native bearer verified by issuer, never trusts a posted account',async()=>{
 const req=(extra={})=>new Request('https://billing.startupbot.ai/v1/plan/status',{method:'POST',body:'{"id":"another"}',headers:{'content-type':'application/json','authorization':'Bearer fixture12345',...extra}});
 const env={ACCOUNTS:{fetch:async(url,init)=>{assert.equal(init.redirect,'manual');return Response.json({user:{id:'bound',emailVerified:true,email:'fixture@example.org'}})}}};
 const stub={request:async(a,u)=>{assert.equal(u.id,'bound');return {ready:true,paid:true,kind:'pass50',models:['test/model'],ends:Date.now()+9000}}};
 for(const h of [{authorization:''},{cookie:'a=b'},{origin:'https://outside.test'}])assert.equal((await nativePlan(req(h),env,stub,'status')).status,401);
 assert.equal((await (await nativePlan(req(),env,stub,'status')).json()).ready,true);
 for(const state of [{pending:true},{paid:true},{review:true}]){
   const request=async()=>({ready:false,kind:'subscription',...state});
   const res=await nativePlan(req(),env,{request},'status');
   assert.equal(res.status,503);
   assert.equal((await res.json()).ready,false);
 }
 assert.equal((await nativePlan(req(),env,{request:async()=>({ready:false})},'status')).status,200);
});
test('native requests check declared size first and leave the body unread until account verification',async()=>{
 for(const action of ['draft','status']){
  const request=length=>new Request('https://billing.startupbot.ai/v1/plan/'+action,{
   method:'POST',body:'{}',headers:{'content-type':'application/json',authorization:'Bearer fixture12345',
    ...(length===undefined?{}:{'content-length':String(length)})}
  });
  let proofs=0;
  const oversized=request((action==='draft'?fileEnvelopeBytes:8192)+1);
  const rejected={ACCOUNTS:{fetch:async()=>{proofs++;return new Response(null,{status:401})}}};
  assert.equal((await nativePlan(oversized,rejected,{},action)).status,413);
  assert.equal(oversized.bodyUsed,false);
  assert.equal(proofs,0);
  const denied=request();
  assert.equal((await nativePlan(denied,rejected,{},action)).status,401);
  assert.equal(denied.bodyUsed,false);
  assert.equal(proofs,1);
  const pending=request(2);
  const unverified={ACCOUNTS:{fetch:async()=>Response.json({user:{id:'buyer',emailVerified:false}})}};
  assert.equal((await nativePlan(pending,unverified,{},action)).status,403);
  assert.equal(pending.bodyUsed,false);
 }
});
test('native draft bounds actual UTF-8 bytes, preserves older pairs and authenticates the plan owner',async()=>{
 const url='https://billing.startupbot.ai/v1/plan/draft';
 const user={id:'verified',emailVerified:true,email:'fixture@example.org'};
 let proofs=0,dispatches=0;
 const env={ACCOUNTS:{fetch:async()=>{proofs++;return Response.json({user})}}};
 const input={id:'a',model:'openrouter/auto',text:'hi',stream:true,history:Array.from({length:20},()=>({question:'Q',answer:'🌍'.repeat(500)}))};
 input.history[0].answer+='x'.repeat(65536-Buffer.byteLength(JSON.stringify(input)));
 const req=(suffix='',headers={})=>new Request(url,{method:'POST',body:JSON.stringify(input)+suffix,headers:{
  'content-type':'application/json','authorization':'Bearer fixture12345',...headers}});
 const stub={streamReply:(owner,body)=>{assert.deepEqual(owner,user);assert.deepEqual(body.history,input.history);dispatches++;return new Response('ok')}};
 for (const request of [req(' '),req(' ',{'content-length':'8'}),req('',{'content-length':'65537'})])
  assert.equal((await nativePlan(request,env,stub,'draft')).status,413);
 assert.equal((await nativePlan(req(),env,stub,'status')).status,413);
 assert.equal((await nativePlan(req(),env,stub,'draft')).status,200);
 assert.equal(proofs,5);assert.equal(dispatches,1);
});
test('native lookup distinguishes issuer trouble, eligibility and temporary account failures',async()=>{
 const req=()=>new Request('https://billing.startupbot.ai/v1/plan/status',{method:'POST',body:'{}',headers:{'content-type':'application/json','authorization':'Bearer fixture12345'}});
 const env={ACCOUNTS:{fetch:async()=>Response.json({user:{id:'bound',emailVerified:true,email:'fixture@example.org'}})}};
 for(const [reason,status] of [['identity',403],['catalog',503],['service',503]]){
   const stub={request:async()=>{throw Error(reason)}};
   assert.equal((await nativePlan(req(),env,stub,'status')).status,status);
 }
 for(const [issuer,status] of [[401,401],[503,503],[429,503]]) {
   const down={ACCOUNTS:{fetch:async()=>new Response(null,{status:issuer})}};
   assert.equal((await nativePlan(req(),down,{},'status')).status,status);
 }
});

test('temporary handoff storage failure returns a private error response',async()=>{
 const request=new Request('https://billing.startupbot.ai/v1/plan/handoff',{method:'POST',
   body:JSON.stringify({lang:'vi',target:'plus'}),
   headers:{'content-type':'application/json',authorization:'Bearer qa-only-token'}});
 const env={ACCOUNTS:{fetch:()=>Response.json({user:{id:'owner',email:'qa@example.test',emailVerified:true}})},
   PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'open',SEAL:'fixture',
   MONTHLY:{getByName:()=>({issueLink:async()=>{throw Error('private service failure')}})}};
 const reply=await nativePlan(request,env,{},'handoff');
 assert.equal(reply.status,503);
 assert.match(reply.headers.get('cache-control'),/no-store/);
 assert.deepEqual(await reply.json(),{ready:false});
});

test('a link created during monthly reconciliation keeps its cleanup and earlier payment wake',async()=>{
 const {scheduleMonthly}=await import('./native-handoff.mjs');
 const started=Promise.withResolvers(),release=Promise.withResolvers();
 let alarm=null,expiry=null;
 const storage={setAlarm:d=>{alarm=d},getAlarm:()=>alarm,deleteAlarm:()=>{alarm=null}};
 const job=scheduleMonthly(storage,async()=>{started.resolve();return release.promise},()=>expiry);
 await started.promise;
 expiry=Date.now()+60100;
 release.resolve(null);
 await job;
 assert.equal(alarm,expiry);
 const earlier=Date.now()+1000;
 await scheduleMonthly(storage,async()=>{alarm=earlier;return expiry+60000},()=>expiry);
 assert.equal(alarm,earlier);
 await scheduleMonthly(storage,async()=>null,()=>null);
 assert.equal(alarm,null);
});

test('native only allows a return to the current verified unpaid checkout',async()=>{
 const req=()=>new Request('https://billing.startupbot.ai/v1/plan/status',{method:'POST',body:'{}',headers:{'content-type':'application/json','authorization':'Bearer fixture12345'}});
 const env={ACCOUNTS:{fetch:async()=>Response.json({user:{id:'owner',emailVerified:true,email:'qa@example.test'}})}};
 const state={kind:'subscription',plan:'starter',eligible:true,paid:false,ready:false,review:false,pending:true,resumePlan:'starter'};
 const status=patch=>nativePlan(req(),env,{request:async()=>({...state,...patch})},'status');
 const response=await status({});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ready:false,resumePlan:'starter'});
 assert.deepEqual(await (await status({hadPaidPeriod:true})).json(),{ready:false,resumePlan:'starter'});
 for(const patch of [{resumePlan:null},{resumePlan:'plus'},{paid:true},{review:true},{eligible:false},
     {retryAfter:60},{settling:true},{reconciling:true},{receiptReview:true},{renewalReview:true},
     {hadPaidPeriod:true,paid:true},{hadPaidPeriod:true,review:true}])
   assert.equal((await status(patch)).status,503);
});
