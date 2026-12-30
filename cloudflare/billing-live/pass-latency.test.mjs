import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeInventory, rules } from './pass-routes.mjs';
import { liveRoute } from '../../apps/ai-pilot/commercial/live-routes.mjs';
const id='deepseek/deepseek-v4-flash';
const basic={model_id:id,status:0,context_length:32000,supported_parameters:['max_tokens'],pricing:{prompt:'0.00000009',completion:'0.00000018'}};
const primary={...basic,tag:'deepinfra/fp8',provider_name:'DeepInfra'};
const fast={...basic,tag:'cohere/fp8',provider_name:'Cohere',uptime_last_30m:100,pricing:{prompt:'0.00000007',completion:'0.00000014'}};
const choose=(candidate,provider=()=>true)=>liveRoute(
  routeInventory({}).limitAPI(async()=>({data:{id,endpoints:[primary,candidate]}})),
  {id,pin:id+'-20260423',prompt:.09,completion:.18,input:.09,output:.18,context:32000},{provider});
test('private Flash has an alternative with the same model and a lower price',async()=>{
  assert.ok(rules.allowed_providers.includes('cohere'));
  assert.equal((await choose(fast)).tag,fast.tag);
});
test('Flash enforces identity, status, price, availability and policy before dispatch',async()=>{
  for(const change of [{model_id:'other/model'},{provider_name:'Other'},{tag:'cohere/fp16'},{status:1},{uptime_last_30m:98},{uptime_last_30m:null},{pricing:{prompt:'0.00001000',completion:'0.00000014'}}]){
    assert.equal((await choose({...fast,...change})).tag,primary.tag);
  }
  assert.equal((await choose(fast,tag=>tag===primary.tag)).tag,primary.tag);
  await assert.rejects(choose(fast,()=>false));
});

test("1214 manual uses the verified Baidu endpoint ceiling independently of the public list price",async()=>{
  const {manualCeiling}=await import('./pass-routes.mjs');
  const {liveCatalog}=await import('../../apps/ai-pilot/commercial/live-routes.mjs');
  const model='deepseek/deepseek-v4.1-flash-1214';
  const price={prompt:'0.000000015',completion:'0.00000006'};
  const row={id:model,canonical_slug:'deepseek/deepseek-v4.1-flash-20261214',
    architecture:{input_modalities:['text'],output_modalities:['text']},
    supported_parameters:['max_tokens'],context_length:32000,
    pricing:{prompt:'0.0000003',completion:'0.0000012'}};
  const e={...basic,model_id:model,tag:"baidu",provider_name:"Baidu",pricing:price};
  const api=(entry,rowInput=row)=>routeInventory({}).limitAPI(async path=>
    path==='models'?{data:[rowInput]}:{data:{id:model,endpoints:[entry]}});
  const policy={version:()=>true,provider:p=>p==="baidu"};
  const {data,autoRows}=await api(e)('models');
  const listed=liveCatalog(data,policy).get(model);
  assert.equal(listed.prompt,.3);
  assert.equal(liveCatalog(autoRows,policy).get(model).completion,1.2);
  const cap=manualCeiling(listed);
  const previous={...listed,input:.15,prompt:.15,output:.6,completion:.6};
  assert.deepEqual(manualCeiling(previous),cap);
  assert.equal(manualCeiling({...previous,prompt:.01}).prompt,.01);
  const route=await liveRoute(api(e),cap,policy);
  assert.equal(route.prompt,.015);
  assert.equal(route.completion,.06);
  for(const delta of [{status:1},{provider_name:"Other"},{tag:"other"},
     {pricing:{...price,prompt:"0.000000016"}},{pricing:{...price,input_cache_write:"0.00001"}}])
    await assert.rejects(liveRoute(api({...e,...delta}),cap,policy));
  for(const r of [{...row,canonical_slug:"vendor/another"},{...row,pricing:{...row.pricing,completion:'0.000002'}}])
    assert.deepEqual((await api(e,r)('models')).data,[]);
});
