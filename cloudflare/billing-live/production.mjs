import {routes,customerAction,customerForAccount,returnToApp} from './customer.mjs';
import {claimHandoff,nativeCustomer} from './native-handoff.mjs';
import {nativePlan} from './native-plan.mjs';
import {WorkerEntrypoint} from 'cloudflare:workers';
import {planForUser,purchasePlan} from './app-plan.mjs';
import {admitted,verifiedBuyer} from './access.mjs';
import {Acceptance} from './adapter.mjs';
import page from './page.mjs';
import {handle,handleWebhook,json} from './access.mjs';
export {Acceptance};
export {Monthly} from './monthly.mjs';
const refused=()=>json({error:'closed'},404);
// A private service binding on the web app calls this only after verifying the issuer identity.
// No HTTP handler accepts a caller-provided account, owner ID or entitlement.
export class AccountPlans extends WorkerEntrypoint {
 async claimCheckout(code,browserUser){return claimHandoff(this.env,code,browserUser)}
 async linkedOrder(proof,browserUser,action,input,deadline){return nativeCustomer(this.env,proof,browserUser,action,input,deadline)}
 async customer(user,action,input,again){
   if(user?.emailVerified!==true||!user.id||typeof user.email!=='string'||!admitted(this.env,user.email))return refused();
   return customerForAccount(this.env,action,user,input,again);
 }
 async lookup(user,action,input){
   if(!user?.id||user.emailVerified!==true||typeof user.email!=='string'||!['status','draft'].includes(action))return {ready:false};
   return planForUser(routes(this.env),user,action,input,'app');
 }
}
export default {
 async fetch(req,env){
  try{
   const u=new URL(req.url);
   const primary=u.origin==='https://startupbot.ai';
   if(!primary&&u.origin!=='https://billing.startupbot.ai')return refused();
   if(!primary&&u.pathname==='/'&&u.searchParams.get('checkout')==='returned')return returnToApp();
   const native=!primary&&!u.search&&u.pathname.match(/^\/v1\/plan\/(status|draft|handoff)$/);
   if(native)return nativePlan(req,env,routes(env),native[1]);
   const hook=!primary&&u.pathname==='/webhooks/dodo';
   const bridge=primary&&u.pathname.match(/^\/billing\/plan\/(status|draft)$/);
   if(bridge)return await purchasePlan(req,bridge[1],async(r,action)=>{
     const buyer=await verifiedBuyer(r,env,action);
     return buyer&&planForUser(routes(env),buyer.user,action,buyer.body,'purchase');
   });
   const action=primary&&!u.search&&u.pathname.match(/^\/billing\/customer\/(session|checkout|invoice|manage)$/);
   if(action)return await customerAction(req,env,action[1]);
   const match=primary&&u.pathname.match(/^\/billing\/acceptance\/(start|register|login|logout|verify|status|purchase|draft)$/);
   if(!match&&!hook)return primary?refused():page.fetch(req,env);
   if(!env.PRIVATE_CONFIG||!env.SEAL)return json({error:'closed'},503);
   if(hook)return await handleWebhook(req,routes(env));
   return await handle(req,env,routes(env,{passOnly:true}),match[1]);
  }catch{return json({error:'not_ready'},503)}
 }
};
