import {test} from "node:test";
import assert from "node:assert/strict";
import {sqlite} from "./sqlite.mjs";
import {answer} from "./providers.mjs";
import {catalogEfforts,efforts} from "./routes.mjs";
const basic={instanceId:"openai",model:"gpt-5.4-mini"};
const secondary={instanceId:"openai",model:"gpt-5.4-nano"};
const alt={instanceId:"anthropic",model:"claude-haiku-4-5"};
async function fixture(t){
  const db=sqlite();t.after(()=>db.close());
  const workspace=db.start("routes",()=>{},basic,{openai:[basic.model,secondary.model],anthropic:[alt.model]});
  const call=(path,method="GET",data={},generate)=>workspace.handle(new URL("https://app.startupbot.ai/api/"+path),method,data,generate);
  const bot=async()=>(await (await call("bots")).json()).bots[0];
  const url="bots/"+(await bot()).id;
  return {bot,patch:data=>call(url,"PATCH",data),send:(data,gen)=>call(url+"/messages","POST",{
    text:"Explain this",sendId:crypto.randomUUID(),...data
  },gen)};
}
test("effort is model-specific and stale selections cannot silently increase spend",async t=>{
  const {bot,patch,send}=await fixture(t);
  assert.deepEqual(efforts("openai","gpt-6.3-astra"),["low","medium","high","xhigh","max"]);
  for(const modelSelection of [{...alt,effort:"high"},{...basic,effort:"max"},{...basic,effort:true}]){
    assert.equal((await patch({modelSelection})).status,422);
  }
  const modelSelection={...basic,effort:"high"};
  assert.equal((await patch({modelSelection})).status,200);
  assert.deepEqual((await bot()).modelSelection,modelSelection);
  assert.equal((await send({webSelection:basic})).status,409);
  let chosen;
  assert.equal((await send({webSelection:modelSelection},async(i,h,p)=>{chosen=p;return "ok"})).status,200);
  assert.deepEqual(chosen,modelSelection);
});
test("separate photo route is never applied to ordinary text",async t=>{
  const {patch,send}=await fixture(t);
  const seen=[],gen=async(i,h,p)=>{seen.push(p);return "ok"};
  const webImage="data:image/jpeg;base64,/9j/"+("A".repeat(80));
  assert.equal((await patch({imageModelSelection:alt})).status,200);
  assert.equal((await send({webImage,webSelection:basic},gen)).status,409);
  assert.equal((await send({webImage,webSelection:alt},gen)).status,200);
  assert.equal((await send({webSelection:basic},gen)).status,200);
  assert.deepEqual(seen,[alt,basic]);
  assert.equal((await patch({imageModelSelection:null})).status,200);
  assert.equal((await send({webImage,webSelection:alt},gen)).status,409);
});
test("only replay explicitly opted-in, rate limited direct text with same-provider fallback",async t=>{
  const {patch,send,bot}=await fixture(t);
  for(const pick of [basic,alt,{...basic,model:"unknown"}])
    assert.equal((await patch({webBackupModel:pick})).status,422);
  assert.equal((await patch({webBackupModel:secondary})).status,200);
  const calls=[];
  const gen=async(i,h,p,report,reject)=>{
    calls.push(p);
    if(p.model===secondary.model)return "Backup response";
    reject?.(429); return null;
  };
  assert.equal((await send({},gen)).status,502);
  assert.equal((await send({webBackupModel:secondary},async()=>null)).status,502);
  assert.equal((await send({webBackupModel:secondary},gen)).status,200);
  assert.deepEqual(calls,[basic,basic,secondary]);
  assert.deepEqual((await bot()).messages.at(-1).modelSelection,secondary);
  await patch({webBackupModel:null});
  assert.equal((await send({webBackupModel:secondary},gen)).status,502);
  assert.equal(calls.length,4);
});
test("only definite provider rejections permit manual retry, no automatic retry",async t=>{
  const old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  const codes=[403,503,429];
  const rejected=[];
  let attempts=0;
  globalThis.fetch=async(url,init)=>{
    assert.deepEqual(JSON.parse(init.body).reasoning,{effort:"medium"});
    return new Response(null,{status:codes[attempts++]});
  };
  for(const _ of codes) await answer({id:"openai",model:basic.model,key:"f",effort:"medium"},"",[],undefined,status=>rejected.push(status));
  assert.deepEqual(rejected,[403,429]);assert.equal(attempts,3);
});

test("Default effort applies only at creation on compatible models, never over an explicit choice", async t=>{
  const db=sqlite();t.after(()=>db.close());
  const workspace=db.start("defaults",()=>{},basic,{openai:[basic.model,secondary.model],anthropic:[alt.model]});
  const call=(path,method,data)=>workspace.handle(new URL("https://app.startupbot.ai/api/"+path),method,data);
  const set=effort=>call("config","PATCH",{newBots:{effort}});
  const add=async modelSelection=>(await (await call("bots","POST",{modelSelection})).json()).bot.modelSelection;
  const list=async()=>(await (await call("bots","GET",{})).json()).bots;
  const initial=(await list())[0];
  assert.equal((await set("high")).status,200);
  assert.equal((await set("ultra")).status,422);
  assert.deepEqual(await add(),{...basic,effort:"high"});
  assert.deepEqual(await add(alt),alt);
  assert.deepEqual(await add({...secondary,effort:"none"}),{...secondary,effort:"none"});
  assert.equal((await set(null)).status,200);
  assert.deepEqual(await add(),basic);
  const bots=await list();
  assert.deepEqual(bots[0].modelSelection,initial.modelSelection);
  assert.equal(bots[1].modelSelection.effort,"high");
});
test("profile import is isolated, rejects extra grants and repeated submissions", async t=>{
  const db=sqlite();t.after(()=>db.close());
  const ws=db.start("profile",()=>{},basic,{openai:[basic.model]});
  const url=new URL("https://app.startupbot.ai/api/bots");
  const create=data=>ws.handle(url,"POST",data);
  const data={webImportProfile:true,name:"Cedar",title:"Editor",description:"Example",soul:"Write prose"};
  for(const extra of [{name:" "},{autoApprove:true},{soul:"🍏".repeat(6100)},{title:2},{soul:undefined}])
    assert.equal((await create({...data,...extra})).status,422);
  const pair=await Promise.all([create(data),create(data)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const saved=(await (await ws.handle(url,"GET",{})).json()).bots.filter(b=>b.name==="Cedar");
  assert.equal(saved.length,1);
  assert.equal(saved[0].title,"Editor");
  assert.ok(!saved[0].autoApprove);
  assert.equal((await create({...data,name:" Cedar "})).status,409);
});
test("a restored draft can retry a rejected send exactly once after the rate limit clears",async t=>{
  const {send}=await fixture(t);
  const data={sendId:crypto.randomUUID()};
  let calls=0;
  const gen=async(i,h,p,report,reject)=>{
    if(++calls===1){reject(429);return null;}
    return "Success";
  };
  assert.equal((await send(data,gen)).status,502);
  assert.equal(calls,1);
  const retries=await Promise.all([send(data,gen),send(data,gen)]);
  assert.equal(retries[0].status,200);
  assert.equal((await send(data,gen)).status,200);
  assert.equal(calls,2);
});
test("an uncertain primary or backup result keeps the send ID reserved",async t=>{
  const {send,patch}=await fixture(t);
  assert.equal((await patch({webBackupModel:secondary})).status,200);
  for(const backup of [false,true]){
    const data={sendId:crypto.randomUUID(),...(backup && {webBackupModel:secondary})};
    let calls=0;
    const gen=async(i,h,p,report,reject)=>{
      if(++calls===1 && backup){reject(429);return null;}
      throw new Error("connection lost");
    };
    assert.equal((await send(data,gen)).status,502);
    assert.equal((await send(data,gen)).status,409);
    assert.equal(calls,backup?2:1);
  }
});
test("profile imports inherit compatible effort without requesting an explicit model",async t=>{
  const db=sqlite();t.after(()=>db.close());
  const ws=db.start("import",()=>{},basic,[]);
  const call=(path,data,method="POST")=>ws.handle(new URL("https://app.startupbot.ai/api/"+path),method,data);
  assert.equal((await call("config",{newBots:{effort:"high"}},"PATCH")).status,200);
  const profile={webImportProfile:true,name:"Cedar",title:"Editor",description:"Example",soul:"Write prose"};
  const res=await call("bots",profile);
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).bot.modelSelection,{...basic,effort:"high"});
  assert.equal((await call("bots",{name:"Other",modelSelection:secondary})).status,422);
});

test("chat maps the desktop choice to the provider wire format without inventing levels",async t=>{
  const old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  const requests=[];
  globalThis.fetch=async(_,init)=>{
    requests.push(JSON.parse(init.body));
    return new Response(null,{status:403});
  };
  for (const [id,model,effort,expected] of [
    ["gemini","gemini-3-flash-preview","medium",{reasoning_effort:"medium"}],
    ["deepseek","deepseek-v4-pro","max",{reasoning_effort:"max"}],
    ["groq","openai/gpt-oss-120b","low",{reasoning_effort:"low"}],
    ["anthropic","claude-sonnet-4-6","high",{output_config:{effort:"high"}}],
    ["openrouter","openai/gpt-5","low",{reasoning:{effort:"low"}}],
    ["openai","gpt-6.3-astra","xhigh",{reasoning:{effort:"xhigh"}}],
    ["openai","gpt-6.3-astra",undefined,{}]
  ]) {
    await answer({id,model,key:id==="openrouter"?"sk-or-fixture":"fixture",effort},"",[]);
    assert.equal(requests.length,1);
    assert.deepEqual(Object.fromEntries(Object.entries(requests.pop()).filter(([key])=>
      ["reasoning","output_config","reasoning_effort"].includes(key))),expected);
  }
  for(const [id,model,effort] of [
    ["deepseek","deepseek-flash","medium"],["anthropic","claude-haiku-4-5","high"],
    ["openai","gpt-4o","medium"],["gemini","gemini-3-flash-preview","max"]
  ]) await answer({id,model,key:"fixture",effort},"",[]);
  assert.equal(requests.length,0);
});

test("OpenRouter uses each credential's advertised model choices, including explicit opt-out",async t=>{
  const {availableCatalog,provider}=await import("./providers.mjs");
  const {webInstance}=await import("./desktop.mjs");
  const old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  const model="openai/gpt-5",id="openrouter";
  globalThis.fetch=async(_,init)=>Response.json({data:[{
    id:model,supported_parameters:["reasoning"],reasoning_efforts:["medium","high"],
    supports_reasoning_effort:init.headers.authorization.endsWith("first")
  }]});
  for(const [account,expected] of [["first",["medium","high"]],["second",[]],["first",["medium","high"]]]) {
    const {ids,supported}=await availableCatalog({id,model,key:"sk-or-fixture-"+account});
    const option=webInstance(provider(id),model,ids,true,supported).models.options[0];
    assert.deepEqual(option.effortLevels,expected);
    const db=sqlite();t.after(()=>db.close());
    const levels=catalogEfforts(id,model,supported);
    const ws=db.start("router",()=>{},{instanceId:id,model},{[id]:ids},undefined,false,undefined,levels);
    const call=(path,data,method="POST")=>ws.handle(new URL("https://app.startupbot.ai/api/"+path),method,data);
    for (const level of ["low","high"]) {
      assert.equal((await call("config",{newBots:{effort:level}},"PATCH")).status,200);
      for (const profile of [{name:"Nova"},{webImportProfile:true,name:"Cedar "+level,title:"Editor",description:"Demo",soul:"Write"}]){
        const created=await call("bots",profile);
        assert.equal(created.status,200);
        assert.equal((await created.json()).bot.modelSelection.effort,expected.includes(level)?level:undefined);
      }
    }
  }
});
test("the bot's app switches persist, fail closed and only permit explicit reads",async t=>{
  const {bot,patch,send}=await fixture(t);
  const gmail={apps:["gmail"]};
  const generate=async(...args)=>{assert.deepEqual(args[6],gmail.apps);return "read ok"};
  for(const apps of [{}, {googledrive:"read"}]){
    assert.equal((await patch({connectorScopes:{apps}})).status,200);
    assert.deepEqual((await bot()).connectorScopes,{apps});
    assert.equal((await send(gmail,generate)).status,422);
  }
  for (const connectorScopes of [null,{}, {apps:{gmail:"write"}},{apps:{constructor:"read"}},
    {apps:{gmail:"read"},accounts:{}},{apps:{"GMAIL":"read"}}]){
    assert.equal((await patch({connectorScopes})).status,422);
    assert.deepEqual((await bot()).connectorScopes,{apps:{googledrive:"read"}});
  }
  assert.equal((await patch({connectorScopes:{apps:{gmail:"read"}}})).status,200);
  assert.equal((await send(gmail,generate)).status,200);
  assert.equal((await send({apps:["gmail","googledrive"]},generate)).status,422);
});
