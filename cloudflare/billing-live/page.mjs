import {benefitsLocale,catalogLanguage} from './benefits.mjs';
import {renderPlans} from './public-plans.mjs';
const headers = {"X-Robots-Tag":"noindex, nofollow","Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; img-src https://startupbot.ai https://app.startupbot.ai/animals/; base-uri 'none'; form-action 'none'; frame-ancestors 'none'","Permissions-Policy":"camera=(), microphone=(), geolocation=()"};
export default {async fetch(req,env={}) {
 const url=new URL(req.url);
 const stop=(status,msg)=>new Response(msg,{status,headers});
 if(!["startupbot.ai","billing.startupbot.ai","app.startupbot.ai"].includes(url.hostname)||url.protocol!=="https:")return stop(404,"Not found");
 if(url.pathname==="/webhooks/dodo"&&req.method==="POST")return stop(503,"Temporarily unavailable");
 if(!["GET","HEAD"].includes(req.method))return stop(405,"Method not allowed");
 if(!["/","/plans","/billing","/billing/"].includes(url.pathname))return stop(404,"Not found");
 const locale=benefitsLocale(url.searchParams.get("lang"),req.headers.get("accept-language"));
 const vi=locale==='vi';
 const nonce=crypto.randomUUID(), lang=catalogLanguage(locale).tag;
 const inApp=url.origin==="https://app.startupbot.ai";
 const csp=headers["Content-Security-Policy"]+(inApp?"; connect-src 'self'":"")+"; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'";
 return new Response(req.method==="HEAD"?null:renderPlans(vi,url.searchParams.get("entry")==="web",nonce,env.CUSTOMER_PORTAL,inApp,locale),
   {headers:{...headers,"Content-Language":lang,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":csp}});
}};
