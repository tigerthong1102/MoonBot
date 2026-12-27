import {DurableObject} from "cloudflare:workers";
import {pathMatch,reply,roleFor,storeFor} from "./store.mjs";

export class Merchant extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.store=storeFor(ctx,env,fetch);
  }
  fetch(req){return this.store.fetch(req);}
  webhook(req,receivedAt){return this.store.fetch(req,receivedAt);}
  alarm(){return this.store.alarm();}
}

export default {
  async fetch(req,env){
    const receivedAt=Date.now();
    const url=new URL(req.url);
    if(url.origin!==env.ORIGIN||url.search)return reply(404);
    if(url.pathname==="/health"&&req.method==="GET")return reply(200,{ok:true});
    if(req.method!=="POST"||!/^application\/json(?:;|$)/i.test(req.headers.get("content-type")||""))return reply(415);
    const hook=pathMatch.test(url.pathname);
    if(!hook){
      if(url.pathname!=="/api/zalo-shop")return reply(404);
      if(!roleFor(req,env))return reply(401);
    }
    try{
      const merchant=env.MERCHANT.getByName(env.STORE_ID);
      return hook?await merchant.webhook(req,receivedAt):await merchant.fetch(req);
    }
    catch{return reply(503,{error:{code:"unavailable"}});}
  }
};
