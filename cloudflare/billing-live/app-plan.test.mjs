import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {routes} from './customer.mjs';
import {planForUser,purchasePlan} from './app-plan.mjs';
const app='https://app.startupbot.ai', testUser={id:'test',emailVerified:true,email:'qa@example.org'};
const status={ready:true,attachments:true,kind:'pass50',email:testUser.email,paid:true,models:['test/model'],remaining:99,ends:Date.now()+600000,order:'private',key:'private',revision:'private'};
const stub={request:async(action,user,input)=>action==='status'?status:{reply:input.text,internal:true}};
const request=(origin=app,method='POST')=>new Request('https://startupbot.ai/billing/plan/status',{method,headers:{'content-type':'application/json',origin,'sec-fetch-site':'same-site','access-control-request-method':'POST','access-control-request-headers':'content-type'}});
test('no wrong-origin preflight, status, or payment mutation',async()=>{
 for(const m of ['POST','OPTIONS'])for(const origin of ['https://elsewhere.example','https://startupbot.ai','https://app.startupbot.ai.example','null']){
  assert.equal((await purchasePlan(request(origin,m),'status',assert.fail)).status,403);
 }
 for(const action of ['purchase','login','register','logout'])assert.equal((await purchasePlan(request(),action,assert.fail)).status,403);
 const response=await purchasePlan(request(app,'OPTIONS'),'draft',assert.fail);
 assert.equal(response.status,204);assert.equal(response.headers.get('access-control-allow-origin'),app);
 assert.equal((await purchasePlan(request(),'status',async()=>null)).status,401);
});
test('only verified paid and active users get plan fields',async()=>{
 for(const data of [{ready:false},{paid:false},{review:true},{kind:'other'},{ends:1}]){
   assert.deepEqual(await planForUser({request:async()=>({...status,...data})},testUser,'status',{},'app'),{ready:false});
 }
 assert.deepEqual(await planForUser(stub,{...testUser,emailVerified:false},'status',{},'app'),{ready:false});
 const r=await purchasePlan(request(),'status',async()=>planForUser(stub,testUser,'status',{},'purchase'));
 assert.equal(r.headers.get('access-control-allow-credentials'),'true');
 const p=await r.json();assert.equal(p.plan,'plus');assert.equal(p.via,'purchase');assert.equal(JSON.stringify(p).includes('private'),false);
});
test('only a cleared monthly status exposes credit availability without balances or receipts',async()=>{
 const monthly={...status,kind:'subscription',periodTag:'grant-1',plan:'plus',remaining:0,
   creditAvailable:true,creditBalance:456789,credits:987654,lots:[{payment:'private'}]};
 for(const via of ['app','native','purchase']){
   const fetchPlan=extra=>planForUser({request:async()=>({...monthly,...extra})},testUser,'status',{},via);
   const value=await fetchPlan({});
   assert.equal(value.creditAvailable,true);
   assert.equal(value.remaining,0);
   assert.equal(value.exhausted,false);
   assert.doesNotMatch(JSON.stringify(value),/private|456789|987654|creditBalance|lots/);
   for(const extra of [{creditAvailable:'true'},{creditAvailable:false},{kind:'pass50'},{pending:true},
     {settling:true},{receiptReview:true},{review:true},{exhausted:true},{reconciling:true}])
     assert.equal((await fetchPlan(extra)).creditAvailable,undefined);
 }
});
test('draft allowlist and no order controls',async()=>{
 await assert.rejects(()=>planForUser(stub,testUser,'draft',{model:'other',text:'aaa',id:'a'},'app'));
 const result=await planForUser(stub,testUser,'draft',{model:'test/model',text:'hello',id:'test-id'},'app');
 assert.deepEqual(result,{reply:'hello',settling:false});
});
test('stream validates authenticated context with no turn cap or model filter',async()=>{
 const entry={id:'a',text:'Hi',model:'test/model',history:Array.from({length:12},(_,i)=>({question:'hi'+i,answer:'a'.repeat(780)})),stream:true};
 let calls=0;
 const service={...stub,streamReply:async(u,{history})=>{
   assert.deepEqual(u,testUser);assert.deepEqual(history,entry.history);calls++;
   return new Response('{"text":"Hi"}\n{"done":true}\n',{headers:{'content-type':'application/x-ndjson'}});
 }};
 for(const changes of [{model:'other'},{history:[{question:'x',answer:false}]},{history:[{question:'x',answer:'😉'.repeat(16384)}]}]){
   await assert.rejects(()=>planForUser(service,testUser,'draft',{...entry,...changes},'app'));
 }
 const res=await purchasePlan(request(),'draft',()=>planForUser(service,testUser,'draft',entry,'purchase'));
 assert.equal(calls,1);assert.match(res.headers.get('cache-control'),/no-store/);assert.equal((await res.text()).trim().split('\n').length,2);
});
test('all paid entry points share an authorized default and return only verified routing fields',async()=>{
 const model='openrouter/auto';
 const models=['openai/gpt-6.3-astra',model];
 const service={request:async action=>action==='status'?{...status,models}:
   {reply:'yes',provider:'Example',model:'example/active',private:'secret',historyTruncated:true,truncated:true}};
 for(const via of ['native','app','purchase']){
  assert.equal((await planForUser(service,testUser,'status',{},via)).defaultModel,model);
  assert.equal((await planForUser(stub,testUser,'status',{},via)).defaultModel,undefined);
  const input={id:'a',model,text:'Hi',history:[{question:'last',answer:''}]};
  input.history[0].answer='a'.repeat(65536-Buffer.byteLength(JSON.stringify(input)));
  assert.deepEqual(await planForUser(service,testUser,'draft',input,via),
    {reply:'yes',settling:false,model:'example/active',provider:'Example',historyTruncated:true,truncated:true});
  input.history[0].answer+='x';
  await assert.rejects(planForUser(service,testUser,'draft',input,via),/too_large/);
  if(via==='purchase')assert.equal((await purchasePlan(request(),'draft',()=>planForUser(service,testUser,'draft',input,via))).status,413);
 }
});
test('web preparation is advertised for passes but disabled on monthly entitlements',async()=>{
 const monthly={request:async()=>({...status,kind:'subscription',periodTag:'grant-1',plan:'plus'})};
 for(const via of ['app','purchase']){
  assert.equal((await planForUser(stub,testUser,'status',{},via)).canPrepare,true);
  assert.equal((await planForUser(monthly,testUser,'status',{},via)).canPrepare,false);
 }
 assert.equal((await planForUser(monthly,testUser,'status',{},'native')).canPrepare,undefined);
});

test('preparation is read-only, needs a paid account and accepts no draft',async()=>{
 let work=0;
 const service={request:async(action,user,data)=>{
  if(action==='status')return status;
  assert.equal(action,'prepare');assert.deepEqual(data,{model:'test/model'});work++;return {prepared:true};
 },streamReply:assert.fail};
 const prepare={prepare:true,model:'test/model'};
 for(const changes of [{model:'unknown'},{text:'secret'},{stream:true},{history:[]}]){
   await assert.rejects(()=>planForUser(service,testUser,'draft',{...prepare,...changes},'app'));
 }
 assert.equal((await planForUser(service,{...testUser,emailVerified:false},'draft',prepare,'app')).ready,false);
 assert.equal(work,0);
 const response=await purchasePlan(request(),'draft',()=>planForUser(service,testUser,'draft',prepare,'purchase'));
 assert.deepEqual(await response.json(),{prepared:true});assert.equal(work,1);
});
test('web chat binding cannot transfer history to a different verified user or purchase session',async()=>{
 const {chatScope}=await planForUser(stub,testUser,'status',{},'app');
 assert.match(chatScope,/^[a-f0-9]{64}$/);
 const body={id:'x',text:'secret draft',model:status.models[0],stream:true,chatScope};
 for(const [via,user] of [['app',{...testUser,id:'changed'}],['purchase',testUser]]) {
  const invite=createHash('sha256').update(user.email).digest('hex');
  const binding=routes({PRIVATE_CONFIG:JSON.stringify({invite}),ACCEPT:{getByName:()=>stub}});
  await assert.rejects(planForUser(binding,user,'draft',body,via),/identity/);
 }
});
test("the three signed entry points preserve files, reject URLs and bound non-file bytes separately",async()=>{
  const attachments={documents:["rows.csv\na,42"],images:[]};
  const input={text:"What is a?",id:"doc",model:"openrouter/auto",stream:true,attachments};
  for(const via of ["app","native","purchase"]){
    let count=0;
    const svc={...stub,streamReply:async (u,v)=>{count++;assert.deepEqual(v.attachments,attachments);return new Response("test")}};
    assert.equal((await planForUser(svc,testUser,"status",{},via)).attachments,true);
    await planForUser(svc,testUser,"draft",input,via);
    for(const extra of [{attachments:{images:["file:///image.jpg"]}},{chatScope:"another"},{history:[{question:"q",answer:"z".repeat(65536)}]},{prepare:true}])
      await assert.rejects(()=>planForUser(svc,testUser,"draft",{...input,...extra},via));
    assert.equal(count,1);
  }
});

test("only a verified empty grant may signal a switch to another connected source",async()=>{
  for(const via of ["app","native","purchase"]){
    const read=async data=>(await planForUser({request:async()=>({...status,remaining:0,...data})},testUser,"status",{},via)).exhausted;
    assert.equal(await read({exhausted:true}),true);
    for(const change of [{exhausted:undefined},{remaining:0.01},{pending:true},{settling:true},{reconciling:true},{receiptReview:true}]){
      assert.equal(await read({exhausted:true,...change}),false);
    }
  }
});

test("image capability is explicit for each model and absent for a legacy grant",async()=>{
  for(const via of ["app","native","purchase"]){
    const read=async data=>planForUser({request:async()=>({...status,...data})},testUser,"status",{},via);
    assert.equal((await read({})).images,false);
    const grant=await read({models:["a/text","a/photo"],imageModels:["a/photo"]});
    assert.deepEqual(grant.imageModels,["a/photo"]);
    assert.equal(grant.images,true);
  }
});
test('a monthly review does not expose an account, key, receipt or models',async()=>{
 const request=async()=>({...status,kind:'subscription',ready:false,paid:true,review:true});
 assert.deepEqual(await planForUser({request},testUser,'status',{},'app'),
   {ready:false,paid:true,pending:false,review:true});
});

test('legacy fixed-model passes without a file capability never display uploads',async()=>{
 const old={request:async()=>({...status,attachments:undefined})};
 for(const via of ['purchase','native','app'])
  assert.equal((await planForUser(old,testUser,'status',{},via)).attachments,false);
});

test('only native can resume an active monthly payment, without clearing settlement or disclosing a link',async()=>{
 const monthly={...status,kind:'subscription',plan:'plus',periodTag:'g',autoRenew:true,settling:true,
   reconciling:true,upgradePending:true,receiptReview:false,resumeUpgrade:'pro',allowedTiers:['pro'],management:{resumeUrl:'private'}};
 const read=(via,extra={})=>planForUser({request:async()=>({...monthly,...extra})},testUser,'status',{},via);
 const result=await read('native');
 assert.equal(result.resumeUpgrade,'pro');
 assert.equal(result.settling,true);
 assert.equal(result.plan,'plus');
 assert.equal(result.management,undefined);
 for(const via of ['app','purchase'])assert.equal((await read(via)).resumeUpgrade,undefined);
 for(const extra of [{pending:true},{receiptReview:true},{upgradePending:false},{allowedTiers:[]},{retryAfter:2}])
   assert.equal((await read('native',extra)).resumeUpgrade,undefined);
});
