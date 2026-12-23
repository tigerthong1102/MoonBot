import {fixtureBindings} from "./session-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import catalog from "../../shared/browser-providers.json" with {type:"json"};
import {authorize} from "./auth.mjs";
import {checkConnection, answer} from "./providers.mjs";

test("the provider list has no unbound buttons and keeps traffic on the chosen service", async t => {
  const mock = t.mock.method(globalThis, "fetch");
  const names = new Set();
  for (const p of catalog) {
    const key=(p.service==="OpenRouter" ? "sk-or-" : "sk-")+randomBytes(24).toString("hex");
    const requests=[];
    mock.mock.mockImplementation(async (url,opts) => {
      const endpoint=new URL(url);
      assert.equal(endpoint.protocol,"https:");
      assert.equal(opts.redirect,"manual");
      assert(!url.includes(key));
      assert(opts.headers.authorization==="Bearer "+key || opts.headers["x-api-key"]===key);
      requests.push(endpoint);
      if (opts.method==="GET") return Response.json({data:p.service==="OpenRouter"?{label:"fake"}:[{id:p.model}]});
      assert.equal(JSON.parse(opts.body).model,p.model);
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:"OK"}]}],
        content:[{type:"text",text:"OK"}],choices:[{message:{content:"OK"},finish_reason:"stop"}]});
    });
    const c=await checkConnection({key, provider:p.id});
    assert.equal(c.id,p.id);
    assert.equal(await answer(c,"Answer briefly",[{role:"user",text:"Hello"}]),"OK");
    assert.equal(requests.length,2);
    assert.equal(requests[0].origin,requests[1].origin);
    names.add(p.name);
  }
  assert.equal(names.size,12);
  const count=mock.mock.callCount();
  for (const id of ["__proto__", "https://example.test/","other", "anthropic"]) {
    assert.equal((await checkConnection({provider:id,key:"sk-proj-not-a-real-key"})).error,422);
  }
  assert.equal(mock.mock.callCount(),count);
});

test("temporary sessions cannot act as email users or resume by API key",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({data:[{id:"gpt-5.4-mini"}]}));
  const env={WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),LOGIN:{limit:()=>({success:true})},MUTATE:{limit:()=>({success:true})}};
  const origin="https://app.startupbot.ai";
  const key="sk-"+randomBytes(24).toString("hex");
  const request=(path,cookie="",data,sid="")=>authorize(new Request(origin+path,{headers:{cookie,origin,"x-startupbot-session":sid},method:data?"POST":"GET",body:JSON.stringify(data)}),env,({user,expires})=>Response.json({isTemp:!!expires&&!user.email}));
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const owners=new Set();
  for (let i=0;i<2;i++) {
    const res=await request("/api/web/temporary","",{provider:"openai",key,userId:"alice"});
    const {id,connected}=await res.json();
    assert(connected);
    const cookie=res.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
    assert(!cookie.includes(key));
    const who=await (await request("/api/auth/session",cookie)).json();
    assert.equal(id,who.id);
    assert.deepEqual(who.scopes,["client"]);
    assert.equal(who.personalBotControls,true);
    assert(!who.email);
    assert(who.expiresAt>Date.now()+179*86400000);
    owners.add(who.environmentId);
    assert.equal((await request("/api/web/temporary",cookie,{key})).status,409);
    assert.equal((await request("/api/bots",cookie,{},"stale")).status,401);
    assert.deepEqual(await (await request("/api/bots",cookie,{},id)).json(),{isTemp:true});
    now+=31*86400000;
    const renewal=await request("/api/auth/session",cookie);
    const fresh=renewal.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
    assert(!fresh.includes(key));
    assert.equal((await renewal.json()).expiresAt,now+180*86400000);
    assert.deepEqual(await (await request("/api/bots",fresh,{},id)).json(),{isTemp:true});
    if(i===0)assert.equal((await request("/api/auth/logout",fresh,{},id)).status,200);
    else now+=181*86400000;
    for(const old of [cookie,fresh])assert.equal((await request("/api/auth/session",old)).status,401);
  }
  assert.equal(owners.size,2);
});

test("a stale page and a restricted account must confirm the actual model before connecting",async t=>{
  let ids;
  const mock=t.mock.method(globalThis,"fetch",async(_url,init)=>{
    assert.equal(init.method,"GET");
    return Response.json({data:ids.map(id=>({id}))});
  });
  for(const [provider,retired,current,other] of [
    ["deepseek","deepseek-v4-flash","deepseek-flash","deepseek-v4-pro"],
    ["gemini","gemini-2.5-flash","gemini-3.5-flash-lite","gemini-3.5-flash"],
    ["kimi","kimi-k2.5","kimi-k3","kimi-k3.1-pro"]
  ]) {
    const key="fixture-"+randomBytes(20).toString("hex");
    ids=[retired,other,provider==="gemini"?"models/"+current:current];
    assert.deepEqual(await checkConnection({provider,key,model:retired}),{suggest:other});
    assert.deepEqual(await checkConnection({provider,key,model:current}),{id:provider,model:current,key});
    ids=[retired,other];
    assert.deepEqual(await checkConnection({provider,key,model:current}),{suggest:other});
    assert.deepEqual(await checkConnection({provider,key,model:other}),{id:provider,model:other,key});
    ids=[retired,null,"text-embedding-004","unexpected"];
    assert.deepEqual(await checkConnection({provider,key}),{error:422});
  }
  assert.equal(mock.mock.callCount(),15);
});

test("a rejected key, quota error or redirect never starts chat or tries another provider",async t=>{
  let status;
  const mock=t.mock.method(globalThis,"fetch",async(_url,opts)=>{
    assert.equal(opts.method,"GET");
    assert.equal(opts.redirect,"manual");
    return new Response(null,{status,headers:{location:"https://example.test/"}});
  });
  for(const p of catalog) {
    const key=(p.service==="OpenRouter"?"sk-or-":"sk-")+randomBytes(24).toString("hex");
    for(status of [401,429,307]){
      const before=mock.mock.callCount();
      assert.deepEqual(await checkConnection({provider:p.id,key}),{error:status===429?429:422});
      assert.equal(mock.mock.callCount(),before+1);
    }
  }
});

test("each browser vision payload sends its question once followed by all images in order",async t=>{
  for(const id of ["openai","anthropic","gemini"]) {
    const model=catalog.find(p=>p.id===id).model;
    const key="sk-"+randomBytes(24).toString("hex");
    const images=["data:image/jpeg;base64,/9j/aaaa","data:image/jpeg;base64,/9j/bbbb"];
    let content;
    const stub=t.mock.method(globalThis,"fetch",async (_,init)=>{
      const data=JSON.parse(init.body);
      content=(data.input??data.messages).at(-1).content;
      return Response.json({status:"completed",output:[],content:[],choices:[]});
    });
    await answer({id,model,key},"",[{role:"user",text:"compare",webImage:images}]);
    stub.mock.restore();
    assert.equal(content.length,3);
    assert.equal(content[0].text,"compare");
    assert.deepEqual(content.slice(1).map(p=>p.source?"data:image/jpeg;base64,"+p.source.data:p.image_url.url??p.image_url),images);
  }
});
