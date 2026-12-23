import test from "node:test";
import assert from "node:assert/strict";
import {media} from "./media.mjs";
import catalog from "../../shared/browser-media.json" with {type:"json"};

const payload=m=>({...m,provider:m.id,prompt:"test pattern",confirmed:true});
const connections=[...new Set(catalog.map(m=>m.id))].map(id=>({id,key:"fake-"+id}));
const hosts={openai:"api.openai.com",gemini:"generativelanguage.googleapis.com",openrouter:"openrouter.ai",grok:"api.grok.com"};
const png="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+s64sAAAAASUVORK5CYII=";
test("media requires explicit confirmation, known model and provider with matching key",async t=>{
  const fetch=t.mock.method(globalThis,"fetch",()=>{throw Error();});
  const data=payload(catalog[0]);
  for(const patch of [{prompt:" "},{prompt:"a".repeat(4001)},{confirmed:false},{model:"different"},{job:"test"},{provider:"anthropic"}]){
    assert.equal((await media({...data,...patch},connections)).status,400);
  }
  assert.equal((await media(data,[])).status,428);
  const clip=payload(catalog.at(-1));
  assert.equal((await media({...clip,job:"../other"},connections)).status,400);
  assert.equal(fetch.mock.callCount(),0);
});
for(const m of catalog)test(m.id+" "+m.model+" only submits once, strips credentials and returns a usable result",async t=>{
  let orders=0;
  const received=[];
  t.mock.method(globalThis,"fetch",async (input,init)=>{
    const addr=new URL(input);
    received.push({addr,init});
    if(!init.headers)return new Response("clip",{headers:{"content-type":"video/mp4"}});
    if(init.method==="GET"){
      if(addr.pathname.endsWith("content")||addr.pathname.endsWith(":download"))return new Response("clip",{headers:{"content-type":"video/mp4"}});
      return Response.json({state:"ACTIVE",status:"done",video:{url:"https://vidgen.x.ai/test.mp4"},unsigned_urls:["https://openrouter.ai/api/v1/videos/job123/content?index=0"]});
    }
    orders++;
    if(m.type==="video")return Response.json({request_id:"job123",polling_url:"https://openrouter.ai/api/v1/videos/job123",steps:[{content:[{type:"video",uri:"https://generativelanguage.googleapis.com/v1beta/files/job123"}]}]});
    return Response.json({data:[{b64_json:png}],candidates:[{content:{parts:[{inlineData:{data:png}}]}}],choices:[{message:{images:[{image_url:{url:"data:image/png;base64,"+png}}]}}]});
  });
  const data=payload(m);
  const r=await media(data,connections);
  if(m.type==="image"){
    assert.equal((await r.json()).src,"data:image/png;base64,"+png);
  }else{
    assert.equal(r.status,202);
    const {job}=await r.json();
    assert.equal(job,"job123");
    const clip=await media({...data,confirmed:false,job},connections);
    assert.equal(clip.status,200);
    assert.equal(await clip.text(),"clip");
  }
  assert.equal(orders,1);
  for(const {addr,init} of received){
    assert.equal(init.redirect,"manual");
    if(addr.hostname==="vidgen.x.ai"){assert.equal(init.headers,undefined);continue;}
    assert.equal(addr.hostname,hosts[m.id]);
    assert.equal(init.headers["x-goog-api-key"]??init.headers.authorization,""+(m.id==="gemini"?"":"Bearer ")+"fake-"+m.id);
  }
});
test("never follow untrusted clip URLs, submit again on failure or forward diagnostics",async t=>{
  const fetch=t.mock.method(globalThis,"fetch",async()=>Response.json({status:"done",video:{url:"https://example.com/other"},unsigned_urls:["https://example.com/other"],error:"private"}));
  for(const m of catalog.filter(m=>m.type==="video" && m.id!=="gemini")){
    const r=await media({...payload(m),job:"test"},connections);
    assert.equal(r.status,502);
    assert.doesNotMatch(await r.text(),/private|example/);
  }
  assert.equal(fetch.mock.callCount(),2);
});
