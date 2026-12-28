import {fixtureBindings} from "./session-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes, createHash} from "node:crypto";
import {authorize} from "./auth.mjs";
import {checkConnection, availableModels, answer} from "./providers.mjs";
import {callbackPage} from "./openrouter.mjs";

const origin="https://app.startupbot.ai";
function browser() {
  const env={WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),LOGIN:{limit:()=>({success:true})},MUTATE:{limit:()=>({success:true})}};
  const cookies=new Map();
  return async (path, body, session, from=origin) => {
    const res=await authorize(new Request(origin+path,{method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
      headers:{cookie:[...cookies].map(([k,v])=>k+"="+v).join("; "),origin:from,...(session?{"x-startupbot-session":session}:{})}
    }),env,()=>Response.json({ok:true}));
    for (const header of res.headers.getSetCookie()) {
      assert.match(header,/Secure; HttpOnly; SameSite=Strict/);
      const pair=header.split(";")[0],pos=pair.indexOf("=");
      cookies.set(pair.slice(0,pos),pair.slice(pos+1));
    }
    return res;
  };
}

test("signed-out OAuth binds verifier to browser, rejects stale state and replays, then rotates on replacement",async t=>{
  const run=browser(), other=browser();
  const start="/api/web/openrouter/start", finish="/api/web/temporary";
  const key="sk-or-v1-"+randomBytes(24).toString("hex");
  let challenge, calls=0;
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    calls++;
    if (url==="https://openrouter.ai/api/v1/auth/keys") {
      assert.equal(init.redirect,"manual");
      const payload=JSON.parse(init.body);
      assert.equal(payload.code_challenge_method,"S256");
      assert.equal(createHash("sha256").update(payload.code_verifier).digest("base64url"),challenge);
      return Response.json({key});
    }
    assert.equal(url,"https://openrouter.ai/api/v1/key");
    assert(init.headers.authorization==="Bearer "+key);
    return Response.json({data:{label:"ok"}});
  });
  assert.equal((await run(start,{},null,"https://other.example")).status,403);
  assert.equal((await run(start,{},"old")).status,401);
  const old=await (await run(start,{})).json();
  const {url,state}=await (await run(start,{})).json();
  const q=new URL(url).searchParams;
  challenge=q.get("code_challenge");
  assert.equal(q.get("state"),state);
  assert.equal(q.get("callback_url"),origin+"/auth/openrouter/callback");
  assert(!q.has("code_verifier"));
  const body={provider:"openrouter",oauth:{state,code:"fixture"}};
  assert.equal((await other(finish,body)).status,403);
  for (const invalid of [{...body,key},{...body,provider:"qwen"},{...body,oauth:{state:old.state,code:"fixture"}}])
    assert(!(await run(finish,invalid)).ok);
  assert.equal(calls,0);
  const result=await run(finish,body);
  assert(!JSON.stringify(result.headers.getSetCookie()).includes(key));
  const info=await result.json();
  assert(info.connected && info.id && !info.key);
  assert.equal(calls,2);
  assert.equal((await run("/api/web/provider",body,info.id)).status,403);
  assert.equal((await run(start,{},"wrong")).status,401);
  const another=await (await run(start,{},info.id)).json();
  challenge=new URL(another.url).searchParams.get("code_challenge");
  const second=await (await run("/api/web/provider",{provider:"openrouter",oauth:{state:another.state,code:"new"}},info.id)).json();
  assert(second.connected && second.id!==info.id);
  assert.equal((await run("/api/bots",{},info.id)).status,401);
  assert.equal(calls,4);
  const page=callbackPage();
  assert.match(page.headers.get("content-security-policy"),/default-src 'none'/);
  assert.match(page.headers.get("cache-control"),/no-store/);
  assert.match(await page.text(),/history.replaceState/);
});

test("direct providers never receive legacy router keys or share a catalog",async t=>{
  const routes=[
    ["qwen","https://dashscope-intl.aliyuncs.com/compatible-mode/v1","qwen-plus","qwen3-coder-next"],
    ["minimax","https://api.minimax.io/v1","MiniMax-M3.1-Flash","MiniMax-M4"],
    ["glm","https://api.z.ai/api/paas/v4","glm-5.4","glm-4.7"]
  ];
  const mock=t.mock.method(globalThis,"fetch");
  for(const [id,base,model,extra] of routes){
    const calls=[];
    mock.mock.mockImplementation(async (url,init)=>{
      calls.push(url);
      if(init.method==="GET")return Response.json({data:[model,extra,"qwen/qwen3-coder-next","glm-image","qwen-tts"].map(id=>({id}))});
      return Response.json({choices:[{message:{content:"OK"},finish_reason:"stop"}]});
    });
    const key="sk-or-v1-never-send-this";
    assert.equal((await checkConnection({key,provider:id})).error,422);
    await assert.rejects(answer({key,model,id},"",[]));
    assert.equal(calls.length,0);
    const info=await checkConnection({key:"fixture-"+randomBytes(24).toString("hex"),provider:id});
    assert.equal(info.model,model);
    assert.deepEqual(await availableModels(info),id==="minimax"?[extra,model]:[model,extra]);
    assert.equal(await answer({...info,model:extra},"",[]),"OK");
    assert.deepEqual(calls,[base+"/models",base+"/models",base+"/chat/completions"]);
  }
});

test("OpenRouter confirms the chosen model against the user's catalog for key and OAuth", async t => {
  const {connectProvider} = await import("./openrouter.mjs");
  const {openRouterRequest} = await import("../../electron/openrouter-pkce.mjs");
  const {default: models} = await import("../../shared/direct-models.json", {with:{type:"json"}});
  const key = "sk-or-v1-"+randomBytes(24).toString("hex");
  const provider = "openrouter";
  let allowed = models.openrouter;
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://openrouter.ai/api/v1/auth/keys") return Response.json({key});
    if (url === "https://openrouter.ai/api/v1/key") return Response.json({data:{label:"ok"}});
    assert.equal(url, "https://openrouter.ai/api/v1/models/user");
    return Response.json({data:allowed.map(id => ({id,architecture:{input_modalities:["text"],output_modalities:["text"]}}))});
  });
  const {chatModels,provider: lookup} = await import("./providers.mjs");
  for (const [id, options] of Object.entries(models)) {
    const data = options.map(model => ({id:model,architecture:{input_modalities:["text"],output_modalities:["text"]}}));
    assert.equal(new Set(options).size, options.length);
    assert.deepEqual(chatModels(lookup(id), {data}).sort(), [...options].sort());
  }
  for (const model of allowed) {
    assert.deepEqual(await checkConnection({provider, key, model}), {id:provider, key, model});
  }
  const pending = await openRouterRequest(origin+"/auth/openrouter/callback", "Test");
  const model = "google/gemini-4-carbon";
  const vault = {get: async () => ({...pending, sid:"test"})};
  const oauth = {state:pending.state, code:"fixture"};
  assert.deepEqual(await connectProvider(vault, "test", {provider, oauth, model}), {id:provider, key, model});
  allowed = ["openai/gpt-oss-120b"];
  assert.deepEqual(await checkConnection({provider, key, model}), {suggest:allowed[0]});
  allowed = [];
  assert.deepEqual(await checkConnection({provider, key, model}), {error:422});
});
