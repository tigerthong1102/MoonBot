import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {checkConnection,remaining,answer,chatModels,provider} from "./providers.mjs";
import {cite,webIntent} from "./web-search.mjs";
import {sqlite} from "./sqlite.mjs";
import catalog from "../../shared/browser-providers.json" with {type:"json"};

const cases={
  openai:["gpt-6.3-astra","gpt-5.4-mini","gpt-6-luna","gpt-6.3-astra-healthcare","gpt-6.2-sol","gpt-6.3-astra-2026-12-01"],
  anthropic:["claude-opus-4-8","claude-haiku-4-5","claude-sonnet-4-6","claude-opus-4-7"],
  gemini:["gemini-3.1-pro-preview","gemini-3.5-flash-lite","gemini-3.1-flash","gemini-3.1-pro-image"],
  grok:["grok-4.10","grok-4.7","grok-4.10-fast"],
  deepseek:["deepseek-v4-pro","deepseek-chat","deepseek-flash"],
  mistral:["mistral-large-latest","mistral-medium-latest","mistral-small-latest"],
  qwen:["qwen3-max","qwen-plus","qwen-turbo","qwen3-coder-next","qwen3-tts"],
  kimi:["kimi-k3.1-pro","kimi-k3","kimi-k3.1-code"],
  minimax:["MiniMax-M4","MiniMax-M3.1-Flash","MiniMax-M4-highspeed"],
  glm:["glm-5.4","glm-5.4-flash","glm-4.7","glm-5.3-pro"],
  groq:["openai/gpt-oss-120b","openai/gpt-oss-20b","openai/gpt-oss-safeguard-20b"],
  openrouter:["openai/gpt-6.3-astra","openai/gpt-oss-120b","anthropic/claude-opus-4-7","openai/gpt-6.3-astra-healthcare"]
};
for(const p of catalog) test(p.id+" uses the current catalog without a billable inference",async t=>{
  const ids=cases[p.id];
  const seen=[];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    assert.equal(init.method,"GET");assert.equal(init.redirect,"manual");
    seen.push(new URL(url).pathname);
    return Response.json({data:url.endsWith("/key")?{label:"verified"}:ids.map((id,i)=>({id,created:100-i})).reverse()});
  });
  const key=(p.id==="openrouter"?"sk-or-":"sk-")+randomBytes(24).toString("hex");
  const info=await checkConnection({key,provider:p.id,autoModel:true});
  assert.equal(info.model,ids[0]);
  assert.ok(seen.at(-1).endsWith(p.id==="openrouter"?"/models/user":p.id==="grok"?"/language-models":"/models"));
  assert.equal(chatModels(p,{data:[{id:ids[1]}]})[0],ids[1]);
});
test("mixed catalogs never surface non-chat models, invalid schemas or nested paths",()=>{
  const ids=["openai/gpt-image-2","openai/gpt-6-live","openai/gpt-6/invalid","openai/gpt-6.3-astra-healthcare","openai/gpt-5-search-api"];
  assert.deepEqual(chatModels(provider("openrouter"),{data:ids.map(id=>({id}))}),[]);
});
test("only server-sourced amounts and key limits are exposed, including zero",async t=>{
  let calls=0;
  const mock=t.mock.method(globalThis,"fetch",async url=>{
    calls++;
    if(url.endsWith("/credits"))return Response.json({data:{total_credits:27,total_usage:24.5}});
    if(url.endsWith("/key"))return Response.json({data:{limit_remaining:0,label:"private"}});
    assert.equal(url,"https://api.deepseek.com/user/balance");
    return Response.json({balance_infos:[{currency:"USD",total_balance:"13.25",private:"no"},{currency:"USD",total_balance:""}]});
  });
  assert.deepEqual(await remaining({id:"openai",key:"sk-test"}),[]);assert.equal(calls,0);
  assert.deepEqual(await remaining({id:"deepseek",key:"sk-ds"}),[{kind:"credit",value:13.25,currency:"USD"}]);
  const account={id:"openrouter",key:"sk-or-test"};
  assert.deepEqual(await remaining(account),[{kind:"credit",value:2.5,currency:"USD"},{kind:"key",value:0,currency:"USD"}]);
  mock.mock.mockImplementation(async ()=>new Response(null,{status:403}));
  assert.deepEqual(await remaining(account),[]);
});
test("source links follow Unicode text, exclude unsafe URLs and preserve the claim",()=>{
  const text="🌎 Sự kiện. 【1】";
  const ann={type:"url_citation",url:"https://example.org/a(b)",start_index:11,end_index:14};
  assert.equal(cite({text,annotations:[ann]}).replaceAll("  "," "),"🌎 Sự kiện. [example.org](https://example.org/a%28b%29)");
  for(const url of ["javascript:alert(1)","file:///x","https://a:b@evil.test","data:text/html,test"])
    assert.equal(cite({text,annotations:[{...ann,url}]}),text);
  assert.ok(cite({text,annotations:[{type:"url_citation",url_citation:{...ann,start_index:0,end_index:10}}]}).startsWith("🌎 Sự kiện. [example.org]"));
});
test("search is scoped to one direct message, never a suggestion or instruction in earlier context",async t=>{
  assert.equal(webIntent("tìm"),"request");
  assert.equal(webIntent("tìm lỗi trong mã"),"");
  const db=sqlite();t.after(()=>db.close());
  const modelSelection={instanceId:"openai",model:"gpt-6-luna"};
  const w=db.start("qa",()=>{},modelSelection,[modelSelection.model]);
  const calls=[];
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    const body=JSON.parse(opts.body);
    calls.push(body);
    return Response.json({status:"completed",output:[
      ...(body.tools?[{type:"web_search_call",status:"completed"}]:[]),
      {type:"message",content:[{type:"output_text",text:"Result",annotations:body.tools?[{type:"url_citation",start_index:6,end_index:6,url:"https://example.org/"}]:[]}]}]});
  });
  const ask=async (path,method="GET",data={})=>w.handle(new URL("https://app.startupbot.ai/api/"+path),method,data,
    (i,h,s,...rest)=>answer({id:s.instanceId,model:s.model,key:"sk-test"},i,h,...rest));
  const [bot]=(await (await ask("bots")).json()).bots;
  await ask("config","PATCH",{webSettings:{aboutMe:"PRIVATE PROFILE",includeProfile:true}});
  const path="bots/"+bot.id+"/messages";
  for(const [i,text] of ["startupbot là gì","ai tạo ra nó","tìm","thanks","/search StartupBot"].entries()){
    const r=await ask(path,"POST",{text,sendId:"ask-"+i,webSelection:modelSelection});
    assert.equal(r.status,200);
  }
  assert.deepEqual(calls.map(c=>c.tool_choice),[undefined,undefined,"required",undefined,"required"]);
  assert.match(calls[0].instructions,/PRIVATE PROFILE/);
  assert.match(calls[2].instructions,/You are Ken, the built-in AI assistant in StartupBot/);
  assert.match(calls[2].instructions,/app\.startupbot\.ai/);
  assert.doesNotMatch(JSON.stringify(calls[2]),/PRIVATE PROFILE/);
  assert.equal(calls[2].tools[0].type,"web_search");
  assert.equal(calls[2].input[0].content,"startupbot là gì");
  assert.equal(calls[4].input.at(-1).content,"StartupBot");
  assert.ok(JSON.stringify(await (await ask("bots")).json()).includes("[example.org](https://example.org/)"));
});
test("an unexecuted search never counts as a verified reply",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:"Result"}]}]}));
  assert.equal(await answer({id:"openai",model:"gpt-6-luna",key:"sk-test"},"",[],undefined,undefined,true),null);
});

test("guest preview tracks general Astra aliases without granting or selecting paid access",async()=>{
  const {selectFeatured}=await import("./featured-model.mjs");
  const rows=(...ids)=>ids.map(id=>({id:"openai/"+id}));
  assert.equal(selectFeatured([]),"gpt-6.3-astra");
  assert.equal(selectFeatured(rows("gpt-6.2-astra","gpt-6.3-astra:batch","gpt-6.2-cyber")),"gpt-6.3-astra");
  const ids=["gpt-5.4-mini","gpt-6.2-astra","gpt-6.3-astra"];
  assert.equal(selectFeatured(rows(...ids)),"gpt-6.3-astra");
  assert.equal(chatModels(provider("openai"),{data:ids.map(id=>({id}))})[0],"gpt-6.3-astra");
});
