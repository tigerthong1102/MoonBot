import {businessRequest} from "../../business-api/service.mjs";
import {DurableObject,WorkerEntrypoint} from "cloudflare:workers";
import {Buffer} from "node:buffer";
import {pathMatch,read,reply,storeFor} from "./store.mjs";
import {shopCommand,tag} from "./tenant-auth.mjs";
import {seal,open} from "../ledger-seal.mjs";
import {Fault} from "../fault.mjs";

const unavailable=()=>reply(503,{error:{code:"unavailable"}});
export class Directory extends DurableObject{
  constructor(ctx,env){
    super(ctx,env);
    this.sql=ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS routes(bot TEXT PRIMARY KEY, tenant TEXT NOT NULL, path TEXT UNIQUE NOT NULL, proof TEXT NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS routes_by_tenant ON routes(tenant)");
  }
  hasShop(tenant){
    return this.sql.exec("SELECT 1 FROM routes WHERE tenant=? LIMIT 1",tenant).toArray().length===1;
  }
  bind(bot,tenant,path,proof){
    const existing=this.sql.exec("SELECT tenant,path FROM routes WHERE bot=?",bot).toArray()[0];
    if(existing&&(existing.tenant!==tenant||existing.path!==path))return false;
    this.sql.exec("INSERT OR REPLACE INTO routes VALUES(?,?,?,?)",bot,tenant,path,proof);
    return true;
  }
  resolve(path,proof){
    return this.sql.exec("SELECT tenant FROM routes WHERE path=? AND proof=?",path,proof).toArray()[0]?.tenant;
  }
  retire(tenant){this.sql.exec("DELETE FROM routes WHERE tenant=?",tenant);}
  release(bot,tenant,path){
    this.sql.exec("DELETE FROM routes WHERE bot=? AND tenant=? AND path=?",bot,tenant,path);
  }
}
const directory=env=>env.DIRECTORY.getByName("routing");
export class Shop extends DurableObject{
  constructor(ctx,env){
    super(ctx,env);
    this.service=null;
  }
  validate(tenant){
    if(!/^[a-f0-9]{64}$/.test(tenant)||!this.env.SHOPS.idFromName(tenant).equals(this.ctx.id))throw Error("invalid scope");
  }
  key(tenant){return Buffer.from(tag(this.env,"issuer",tenant),"hex");}
  async active(tenant){
    this.validate(tenant);
    const kv=this.ctx.storage.kv,vault=kv.get("issuer");
    if(!vault || kv.get("retired"))return false;
    const id=open(this.key(tenant),tenant,vault);
    if(tag(this.env,"owner",id)!==tenant)return false;
    const active=await this.env.OWNER_STATUS.active(id);
    return active===true && !kv.get("retired");
  }
  async retire(tenant){
    this.validate(tenant);
    return this.ctx.blockConcurrencyWhile(async()=>{
      const storage=this.ctx.storage;
      storage.kv.put("retired",true);
      this.service?.shutdown();
      this.service=null;
      await storage.deleteAlarm();
      await storage.deleteAll();
      storage.kv.put("retired",true);
      await directory(this.env).retire(tenant);
      return true;
    });
  }
  start(tenant){
    this.validate(tenant);
    if(this.ctx.storage.kv.get("retired"))throw new Fault(403,"forbidden");
    if(this.service)return this.service;
    const env=this.env;
    const key=Buffer.from(tag(env,"store",tenant),"hex").toString("base64");
    const options={
      allowPlan:env.BOT_ALLOW_PLAN==="1",limit:Number(env.BOT_DAILY_LIMIT),defaultLimit:Number(env.BOT_DEFAULT_LIMIT||env.BOT_DAILY_LIMIT),
      parallel:Number(env.BOT_PARALLEL||1),rate:Number(env.BOT_PER_SECOND||1),
      bind:async(bot,endpoint,secret)=>{
        const ok=await directory(env).bind(tag(env,"bot",bot),tenant,tag(env,"path",endpoint),tag(env,"proof",endpoint,secret));
        if(!ok)throw new Fault(409,"shop_already_bound");
      },
      release:(bot,endpoint)=>directory(env).release(tag(env,"bot",bot),tenant,tag(env,"path",endpoint)),
    };
    const send=this.provider(tenant);
    const guarded=async(...args)=>{
      if(!await this.active(tenant))throw new Fault(403,"forbidden");
      return send(...args);
    };
    this.service=storeFor(this.ctx,{ORIGIN:env.ORIGIN,STORE_ID:tenant,STORE_KEY:key,INBOX_MODE:"direct"},guarded,options);
    return this.service;
  }
  provider(){return fetch;}
  async action(tenant,session,body,account,business=false){
    if(typeof session!=="string"||!session||!body||typeof body!=="object")return reply(400);
    if(!account || tag(this.env,"owner",account)!==tenant)return reply(403);
    this.validate(tenant);
    const kv=this.ctx.storage.kv;
    if(kv.get("retired"))return reply(403);
    // The Apps directory can enumerate existing links without provisioning a shop.
    if(business && body.action==="list" && body.version===1 && !kv.get("issuer"))
      return reply(200,{links:[],sources:[]});
    // Even a first report or template can create durable data before bot enrollment.
    const valid=kv.get("issuer")?await this.active(tenant):await this.env.OWNER_STATUS.enroll(account);
    if(valid!==true || kv.get("retired"))return reply(403);
    const store=this.start(tenant);
    if(!kv.get("issuer"))kv.put("issuer",seal(this.key(tenant),tenant,account));
    if(!this.ctx.storage.kv.get("scope"))this.ctx.storage.kv.put("scope",tenant);
    if(business){
      const key=Buffer.from(tag(this.env,"retail",tenant),"hex");
      return businessRequest({kv,key,authorize:()=>this.active(tenant),fetcher:this.provider(),command:b=>store.command(session,b)},body);
    }
    return store.command(session,body);
  }
  async webhook(tenant,req,receivedAt=Date.now()){
    if(!await this.active(tenant))return reply(403);
    return this.start(tenant).fetch(req,receivedAt);
  }
  async alarm(){
    const tenant=this.ctx.storage.kv.get("scope");
    if(tenant && await this.active(tenant))return this.start(tenant).alarm();
  }
}
export class ZaloAccounts extends WorkerEntrypoint {
  async retire(account){
    if(typeof account!=="string"||!account)return false;
    const tenant=tag(this.env,"owner",account);
    return this.env.SHOPS.getByName(tenant).retire(tenant);
  }
  async business(account,session,body,email){
    try{return await shopCommand(this.env,account,session,body,email,true);}
    catch{return unavailable();}
  }
  async command(account,session,body,email){
    try{return await shopCommand(this.env,account,session,body,email);}
    catch{return unavailable();}
  }
}
export async function route(req,env){
  const receivedAt=Date.now();
  const url=new URL(req.url),path=url.pathname;
  if(url.origin!==env.ORIGIN||url.search||!env.STORE_KEY||Buffer.from(env.STORE_KEY,"base64").length!==32)return reply(404);
  try{
    if(req.method==="GET"&&path==="/health")return reply(200,{ok:true});
    if(req.method==="GET"&&["/","/mobile"].includes(path)){
      return new Response(null,{status:302,headers:{location:"https://app.startupbot.ai/", "cache-control":"no-store","referrer-policy":"no-referrer"}});
    }
    if(!pathMatch.test(path))return reply(404);
    if(req.method!=="POST"||!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")||""))return reply(415);
    const hook=pathMatch.exec(path);
    if(hook){
      const secret=req.headers.get("x-bot-api-secret-token");
      if(!/^[A-Za-z0-9_-]{43}$/.test(secret||""))return reply(403);
      const pathId=tag(env,"path",hook[1]),proof=tag(env,"proof",hook[1],secret);
      const event=await read(req);
      const body=JSON.stringify(event);
      // The inbox commits the event ID and outbox in one transaction. A second
      // delivery can acknowledge that commit but cannot retry an outbound send.
      for(let attempt=0;attempt<3;attempt++){
        if(attempt)await new Promise(resolve=>setTimeout(resolve,attempt*140+Math.floor(Math.random()*70)));
        try{
          const tenant=await directory(env).resolve(pathId,proof);
          if(!tenant)return reply(403);
          const copy=new Request(req.url,{method:"POST",headers:{"content-type":"application/json","x-bot-api-secret-token":secret},body});
          const result=await env.SHOPS.getByName(tenant).webhook(tenant,copy,receivedAt);
          if(result.status!==503||attempt===2)return result;
          await result.body?.cancel();
        }catch(error){
          if(error?.overloaded||attempt===2)throw error;
        }
      }
      return unavailable();
    }
    return reply(404);
  }catch(e){return e instanceof Fault?reply(e.status,{error:{code:e.message}}):unavailable();}
}
export default {fetch:route};
