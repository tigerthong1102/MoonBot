import {benefitsLocale} from './benefits.mjs';
import {renderPlans} from './public-plans.mjs';
const headers = {"X-Robots-Tag":"noindex, nofollow","Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; img-src https://startupbot.ai; base-uri 'none'; form-action 'none'; frame-ancestors 'none'","Permissions-Policy":"camera=(), microphone=(), geolocation=()"};
function vietnamese(lang,header) {
 if (/^(en|vi)$/i.test(lang)) return lang.toLowerCase()==="vi";
 let vi=false, best=0;
 for(const locale of (header || "").split(",")) {
   const [tag,...params]=locale.trim().toLowerCase().split(";").map(s=>s.trim());
   if(!/^(en|vi)(-|$)/.test(tag)) continue;
   const q=params.map(p=>p.trim()).find(p=>p.startsWith("q="));
   const weight=q ? Number(q.slice(2)) : 1;
   if(weight > best && weight <= 1){best=weight;vi=tag.startsWith("vi")}
 }
 return vi;
}
export default {async fetch(req,env={}) {
 const url=new URL(req.url);
 const stop=(status,msg)=>new Response(msg,{status,headers});
 if(!["startupbot.ai","billing.startupbot.ai","app.startupbot.ai"].includes(url.hostname)||url.protocol!=="https:")return stop(404,"Not found");
 if(url.pathname==="/webhooks/dodo"&&req.method==="POST")return stop(503,"Temporarily unavailable");
 if(!["GET","HEAD"].includes(req.method))return stop(405,"Method not allowed");
 if(!["/","/plans","/billing","/billing/"].includes(url.pathname))return stop(404,"Not found");
 const locale=benefitsLocale(url.searchParams.get("lang"),req.headers.get("accept-language"));
 const vi=vietnamese(url.searchParams.get("lang"),req.headers.get("accept-language"));
 const nonce=crypto.randomUUID(), lang=vi?"vi":"en";
 const inApp=url.origin==="https://app.startupbot.ai";
 const csp=headers["Content-Security-Policy"]+(inApp?"; connect-src 'self'":"")+"; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'";
 return new Response(req.method==="HEAD"?null:renderPlans(vi,url.searchParams.get("entry")==="web",nonce,env.CUSTOMER_PORTAL,inApp,locale),
   {headers:{...headers,"Content-Language":lang,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":csp}});
}};
