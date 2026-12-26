import {Buffer} from "node:buffer";
import {createHmac} from "node:crypto";
import {reply} from "./store.mjs";

export const tag=(env,...parts)=>createHmac("sha256",Buffer.from(env.STORE_KEY,"base64"))
  .update(JSON.stringify(["zalo-service-v1",env.ORIGIN,...parts])).digest("hex");

// Called only by the verified account service through a private Worker binding.
// A renderer cannot choose a store or submit an identity in the command body.
export async function shopCommand(env,account,session,body,email){
  if(typeof account!=="string"||!account||typeof session!=="string"||!session||
      !env.ORIGIN||Buffer.from(env.STORE_KEY||"","base64").length!==32)return reply(401);
  if(!body||typeof body.action!=="string"||Array.isArray(body))return reply(400);
  const tenant=tag(env,"owner",account);
  if(!(await env.ACCESS.limit({key:tenant})).success)return reply(429);
  const binding=tag(env,"session",account,session);
  if(body.action==="identity")return reply(200,{account:email,binding});
  if(body.binding!==binding)return reply(409,{error:{code:"account_changed"}});
  // Checking for alerts must not provision an empty shop for every signed-in user.
  if(body.action==="attention" && env.DIRECTORY && !(await env.DIRECTORY.getByName("routing").hasShop(tenant)))
    return reply(200,{connected:false});
  if(["begin","activate"].includes(body.action)&&!(await env.LOGIN.limit({key:tenant})).success)return reply(429);
  return env.SHOPS.getByName(tenant).action(tenant,binding,body,account);
}
