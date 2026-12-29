// Optional, isolated HTTPS path for the Zalo stress test. No external listeners.
import assert from "node:assert/strict";
import { spawn,execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync,writeFileSync } from "node:fs";
import { request } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export async function startEdge(f,bot) {
  const server=createServer().listen(0,"127.0.0.1");
  await once(server,"listening");
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const pem=join(f.dir,"loopback.pem");
  execFileSync("openssl",["req","-new","-x509","-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1",
    "-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1",
    "-keyout","local.key","-out","local.crt"],{cwd:f.dir,stdio:"ignore"});
  const ca=readFileSync(join(f.dir,"local.crt"));
  writeFileSync(pem,Buffer.concat([ca,readFileSync(join(f.dir,"local.key"))]),{mode:0o600,flag:"wx"});
  const cfg=fileURLToPath(new URL("../../apps/ai-pilot/zalo-webhook.haproxy.cfg",import.meta.url));
  const child=spawn(process.env.STARTUPBOT_QA_HAPROXY || "haproxy",["-db","-f",cfg],{
    cwd:f.dir,stdio:["ignore","ignore","inherit"],env:{PATH:process.env.PATH,
      ...process.env.STARTUPBOT_QA_PROXY_LIBS?{DYLD_LIBRARY_PATH:process.env.STARTUPBOT_QA_PROXY_LIBS}:{},
      ZALO_FRONT_PORT:String(port),ZALO_ACCOUNT_PORT:new URL(f.url).port,ZALO_FRONT_PEM:pem}});
  let closed=false;
  const end=new Promise(resolve=>child.once("close",()=>{closed=true;resolve();}));
  const close=async()=>{if(!closed)child.kill();await end;};
  const path=new URL(bot.url).pathname;
  const post=(item,route=path,secret=bot.secret)=>new Promise((resolve,reject)=>{
    const req=request({hostname:"127.0.0.1",port,path:route,ca,method:"POST",agent:false,
      signal:AbortSignal.timeout(60000),headers:{"content-type":"application/json","x-bot-api-secret-token":secret}},res=>{
      res.on("error",reject).on("end",()=>resolve(res.statusCode));
      res.resume();
    });
    req.on("error",reject).end(JSON.stringify(item));
  });
  try{
    await once(child,"spawn");
    const until=Date.now()+15000;
    for(;;){
      if(closed)throw Error("HAProxy exited before startup");
      try{assert.equal(await post({},"/mobile"),404);break;}
      catch(error){if(error.code!=="ECONNREFUSED" || Date.now()>=until)throw error;}
      await delay(50);
    }
    assert.equal(await post({},path+"?x"),404);
    assert.equal(await post({},path,"x".repeat(43)),403);
    assert.equal(await post({event_name:"verification"}),200);
    return {post,close};
  }catch(error){await close();throw error;}
}
