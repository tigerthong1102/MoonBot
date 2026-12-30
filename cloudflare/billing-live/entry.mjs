import {creditReturn} from './credit-view.mjs';
import {orderPage} from './order-page.mjs';
import page from "./page.mjs";
export default {
  async fetch(request,env) {
    const u=new URL(request.url);
    if(u.origin!=="https://startupbot.ai") return new Response("Not found",{status:404});
    if(/^\/billing\/plan\/(status|draft)$/.test(u.pathname)&&['POST','OPTIONS'].includes(request.method)&&!u.search){
      try{return await env.BILLING.fetch(request)}catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}})}
    }
    if(u.pathname==='/billing/credits/test-return'&&['GET','HEAD'].includes(request.method))return creditReturn(request);
    if(u.pathname==='/billing/return'&&['GET','HEAD'].includes(request.method))return new Response(null,{status:303,headers:{Location:'https://app.startupbot.ai/#plan-updated','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
    if(/^\/billing\/customer\/(session|checkout|invoice|manage)$/.test(u.pathname)&&request.method==='POST'&&!u.search){
      try{return await env.BILLING.fetch(request)}catch{return Response.json({error:'unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}
    }
    if(u.pathname==='/billing/acceptance'&&['GET','HEAD'].includes(request.method))return new Response(null,{status:303,headers:{Location:'https://app.startupbot.ai/#plan-updated','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}});
    if(/^\/billing\/acceptance\/(start|register|login|verify|status|purchase|logout|draft)$/.test(u.pathname)&&request.method==='POST'&&!u.search){
      try{return await env.BILLING.fetch(request)}catch{return Response.json({error:'unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}
    }
    if(!["/billing","/billing/"].includes(u.pathname)){
      if(u.pathname.startsWith("/billing/"))return new Response("Not found",{status:404,headers:{"cache-control":"no-store"}});
      return env.SITE.fetch(request);
    }
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    if(u.searchParams.has('plan')||u.searchParams.has('view'))return orderPage(request);
    return page.fetch(request,env);
  },
};
