import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import { randomBytes,randomUUID } from "node:crypto";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

export async function shopFixture({zaloInboxDesk,...overrides}={},second=false,secondShop=undefined) {
  const f=await startMobileFixture();
  const shop={products:[{name:"Cơm gà",price:45000,limit:160},{name:"Cơm chay",price:35000,limit:100}],fee:15000};
  const cfg={owner:"alice",token:"17:synthetic-only",botId:"17",shop,limit:1000,...overrides};
  f.settings.mobileAccountChat=true;
  if(zaloInboxDesk!==undefined)f.settings.zaloInboxDesk=zaloInboxDesk;
  f.settings.zaloShop={key:randomBytes(32),shops:[cfg]};
  const bot={url:"",secret:"",verified:true,sent:[],calls:[],lose:false,id:"17"};
  const west={...bot,sent:[],calls:[],id:"18"};
  if (second) f.settings.zaloShop.shops.push({...cfg,shop:secondShop ?? cfg.shop,slot:"west",botId:"18",token:"18:synthetic-only",label:"Chi nhánh Tây"});
  const hook=(payload,secret=bot.secret,target=bot)=>fetch(f.url+new URL(target.url).pathname,{method:"POST",headers:{
    "content-type":"application/json","x-bot-api-secret-token":secret},body:JSON.stringify(payload)});
  let last=0;
  const rawEvent=(id,text,patch={})=>({event_name:"message.text.received",message:{date:last=Math.max(Date.now(),last+1),
    message_id:randomUUID(),from:{id,is_bot:false},chat:{id:"room-"+id,chat_type:"PRIVATE"},text,...patch}});
  const event=(id,text,patch={})=>rawEvent(id,
    text.startsWith("/") || /^(?:xong|đã giao|đang giao) dh/iu.test(text) || ["cook","driver","kitchen"].includes(id)
      ?text:"Đồng ý cho bot xử lý đơn: "+text,patch);
  const main=bot;
  f.behavior.zalo=async (url,body,init)=>{
    const bot=second && url.pathname.startsWith("/bot18:")?west:main;
    const method=url.pathname.split("/").pop();
    bot.calls.push(method);
    const ok=result=>Response.json({ok:true,result});
    if (init.redirect!=="error") throw Error("redirects");
    if (method==="request-login") return ok({loginUrl:"https://bot.zaloplatforms.com/fixture",zbsk:"secret-fixture"});
    if (method==="get-login-status") return ok({isLogin:true,botToken:"17:synthetic-only",botId:bot.id});
    if (url.pathname.split("/")[1]!== (bot===west?"bot18:synthetic-only":"bot17:synthetic-only")) return Response.json({ok:false,error_code:401});
    if (method==="getMe") return ok({id:bot.id,account_name:bot===west?"Tiệm Cam":"Bếp Mây"});
    if (method==="getWebhookInfo") return ok({url:bot.url});
    if (method==="deleteWebhook") {bot.url="";return ok({url:""});}
    if (method==="setWebhook" || method==="testWebhook") {
      if (method==="setWebhook") {bot.url=body.url;bot.secret=body.secret_token;}
      const reply=await hook({event_name:"verification"},bot.secret,bot);
      const verification={url:bot.url,ok:reply.status===200 && bot.verified};
      return ok(method==="testWebhook"?verification:{url:bot.url,verification});
    }
    if (method==="sendMessage" || method==="sendPhoto") {
      if (method==="sendPhoto") {
        if (!(body instanceof FormData) || body.get("photo")?.type!=="image/png" || init.headers?.["content-type"]) throw Error("photo");
        bot.sent.push({chat_id:body.get("chat_id"),text:body.get("caption"),photo:body.get("photo")});
      } else bot.sent.push(body);
      if (bot.lose) throw Error("lost receipt");
      return ok({message_id:randomUUID()});
    }
    throw Error("unexpected API");
  };
  let cookie;
  try {
    await f.reopen();
    cookie=await f.login("alice");
  } catch(error) {
    try { await f.close(); }
    catch(cleanup) { throw new AggregateError([error,cleanup],"Zalo fixture setup and cleanup failed"); }
    throw error;
  }
  const call=(body,c=cookie)=>f.call("/zalo-shop",c,{account:"alice",historyGeneration:0,...body});
  async function command(action,extra={},row) {
    const response=await call({action,...extra,thread:row?.thread,revision:row?.revision});
    const data=await response.json();
    if (!response.ok) throw Error(action+" "+data?.error?.code);
    return data;
  }
  const activate=async (candidate)=> {
    const {id,accountId}=candidate || await command("begin");
    return command("activate",{id,accountId,termsVersion,consent:true,automation:true,shop});
  };
  return {f,bot,west,cookie,hook,event,rawEvent,command,call,activate,shop};
}
