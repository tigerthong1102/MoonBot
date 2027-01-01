import test from 'node:test';
import assert from 'node:assert/strict';
import entry from './entry.mjs';
for(const lang of ['vi','en']){
 test('Dodo Test return isolated from subscription '+lang,async()=>{
   const req=new Request('https://startupbot.ai/billing/credits/test-return?status=succeeded&payment_id=not_a_receipt',{headers:{'Accept-Language':lang}});
   const r=await entry.fetch(req,{});
   const body=await r.text();
   assert.equal(r.status,200);assert.match(body,/Dodo Test/);assert.match(body,/12 (tháng|months)/);
   assert.doesNotMatch(body,/0,50 USD|Plus|<form|checkout\.dodo|not_a_receipt|<button/);
 });
}
