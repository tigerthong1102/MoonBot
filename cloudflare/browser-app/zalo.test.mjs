import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {authorize,vault} from "./auth.mjs";

for(const name of ["zalo","business"])test(name+" requires the same signed StartupBot session and no AI provider",async()=>{
  const origin="https://app.startupbot.ai",url=origin+"/api/connections/"+name;
  const calls=[];
  let revoked=false;
  const env={
    WEB_SECRET:randomBytes(32).toString("base64"),
    WORKSPACES:{idFromName:s=>s,get:()=>({exchange:async()=>!revoked})},
    MUTATE:{limit:async()=>({success:true})},
    ACCOUNTS:{async fetch(req){
      assert.equal(req.headers.get("authorization"),"Bearer verified");
      if(new URL(req.url).pathname==="/v1/me")
        return Response.json({user:{id:"alice",email:"seller@example.test",emailVerified:true}});
      assert.equal(new URL(req.url).pathname,"/v1/connections/"+name);
      calls.push(await req.json());
      return Response.json({error:{code:"account_changed"}},{status:409,headers:{"set-cookie":"blocked=1"}});
    }},
  };
  const send=async({sid="one",site=origin,temporary=false,body={action:"sync"}}={})=>{
    const session=await vault(env,new Request(url)).set(new Response(), "__Host-sb-web",
      {userId:"alice",id:"one",token:"verified",temporary},60);
    const req=new Request(url,{method:"POST",headers:{origin:site,"x-startupbot-session":sid,
      cookie:session.headers.get("set-cookie").split(";")[0],"content-type":"application/json"},body:JSON.stringify(body)});
    return authorize(req,env,()=>assert.fail("unexpected provider dispatch"));
  };
  assert.equal((await send({site:"https://example.test"})).status,403);
  assert.equal((await send({sid:"two"})).status,401);
  assert.equal((await send({temporary:true})).status,403);
  assert.equal((await send({body:{action:"begin",token:"x".repeat(65536)}})).status,400);
  const result=await send();
  assert.equal(result.status,409);
  assert.deepEqual(await result.json(),{error:{code:"account_changed"}});
  assert.equal(result.headers.get("set-cookie"),null);
  assert.match(result.headers.get("cache-control"),/no-store/);
  revoked=true;
  assert.equal((await send()).status,401);
  assert.deepEqual(calls,[{action:"sync"}]);
});
