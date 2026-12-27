import {testBooks} from "./books.mjs";
// Private, single-store acceptance environment. Never serve user accounts or real order books here.
// The server knows only credential hashes. Ciphertexts use one independent key per session.
import {DurableObject} from "cloudflare:workers";
const headers={"cache-control":"no-store","content-type":"application/json","x-content-type-options":"nosniff","referrer-policy":"no-referrer"};
const response=(status,data={})=>new Response(JSON.stringify(data),{status,headers});
const cutoff=env=>Number(env.UNTIL);
const expired=env=>!Number.isSafeInteger(cutoff(env)) || Date.now()>=cutoff(env);
const sessions=["iphone","web","desktop"];
export class Replicas extends DurableObject {
  async exercise(range,key){
    if(expired(this.env))throw Error();
    await this.ctx.storage.setAlarm(cutoff(this.env));
    this.run??=testBooks(this.ctx.storage,key);
    return this.run(range);
  }
  async replace(batch) {
    if(expired(this.env))return 410;
    const old=await this.ctx.storage.get("batch");
    if(batch.version<=(old?.version??0))return 409;
    await this.ctx.storage.setAlarm(cutoff(this.env));
    await this.ctx.storage.put("batch",batch);
    return 200;
  }
  async read(role) {
    const batch=await this.ctx.storage.get("batch");
    return batch&&!expired(this.env)?{version:batch.version,box:batch[role]}:null;
  }
  async alarm(){await this.ctx.storage.deleteAll();}
}
async function body(req){
  const limit=96000;
  if(!req.body || Number(req.headers.get("content-length"))>limit)throw Error();
  const reader=req.body.getReader();
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let n=0,s="";
  while(true){
    const part=await reader.read();
    if(part.done)break;
    n+=part.value.length;
    if(n>limit){void reader.cancel();throw Error();}
    s+=decoder.decode(part.value,{stream:true});
  }
  return JSON.parse(s+decoder.decode());
}
export default {
  async fetch(req,env) {
    const url=new URL(req.url);
    if(url.protocol!=="https:"||url.search||!["/v1/sync","/v1/exercise"].includes(url.pathname)||expired(env))return response(404);
    const token=req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if(!token)return response(401);
    const id=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    const identity=Array.from(new Uint8Array(id),b=>b.toString(16).padStart(2,"0")).join("");
    const role=Object.entries(JSON.parse(env.HASHES)).find(([,hash])=>identity===hash)?.[0];
    if(!role)return response(403);
    if(url.pathname==="/v1/exercise"){
      if(role!=="publisher"||req.method!=="POST")return response(403);
      let range;
      try{range=await body(req);}catch{return response(400);}
      const {start,count}=range??{};
      if(!Number.isInteger(start)||!Number.isInteger(count)||start<1||count<0||count>10||start+count>1001)return response(400);
      const key=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("ledger-v1:"+token));
      try{return response(200,await env.REPLICAS.getByName("books").exercise({start,count},key));}
      catch{return response(503);}
    }
    const stub=env.REPLICAS.getByName("private");
    if(req.method==="GET"&&sessions.includes(role)){
      const value=await stub.read(role);
      return value?response(200,value):response(404);
    }
    if(req.method!=="PUT"||role!=="publisher")return response(403);
    let batch;
    try{batch=await body(req);}catch{return response(400);}
    if(!Number.isSafeInteger(batch?.version)||batch.version<1||Object.keys(batch).length!==4||
      sessions.some(k=>typeof batch[k]!=="string"||!(/^[A-Za-z0-9+/]{48,30000}={0,2}$/.test(batch[k]))))return response(400);
    return response(await stub.replace(batch));
  }
};
