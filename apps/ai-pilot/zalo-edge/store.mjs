import {oaProfile} from "./oa-profile.mjs";
import {Buffer} from "node:buffer";
import {createHmac,timingSafeEqual} from "node:crypto";
import {privacyRequest} from "../zalo-shop-consent.mjs";
import {normalizeOrderText} from "../../../shared/zalo-units.ts";
import {eventReceipt} from "../zalo-shop-store.mjs";
import {database} from "./database.mjs";
import {createShop} from "../zalo-hub.mjs";
import {Fault} from "../fault.mjs";
import {digest} from "../ledger-digest.mjs";
import {open,seal} from "../ledger-seal.mjs";
import {normalizedOfficialText} from "../../../server/zalo-official.ts";

const owner="private";
const readers=new Set(["attention","sync","report","statement","overview","audit","readLayout"]);
const writers=new Set(["edit","step","collect","ticketReply","ticketState"]);
const admin=new Set(["cashierInvite","cashierPair","cashierForget","posMode","posPrint","posStart","posStop","posClaim","posVerify","posReceipt","saleClaim","saleVerify","saleReceipt","checkHandoff","begin","activate","reconnect","pause","disconnect","cancelLogin","resolve","startSales","seller","saveLayout",
  "invite","approveRole","removeRole","destination","payment","refund","reconcileOffline","assign","inventory","importCatalog","addProduct","newShift","previewPaymentQr","paymentQr","answers"]);
export const allowedAction=(role,action)=>!!role && (readers.has(action) || writers.has(action) || (role==="admin" && admin.has(action)));
const headers={"cache-control":"no-store","content-type":"application/json; charset=utf-8","referrer-policy":"no-referrer","x-content-type-options":"nosniff"};
export const reply=(status,data={})=>new Response(JSON.stringify(data),{status,headers});
export const pathMatch=/^\/hooks\/zalo-shop\/([\w-]{32})$/;
const deny=()=>{throw new Fault(403,"forbidden");};
const same=(a,b)=>a?.byteLength===b.byteLength && timingSafeEqual(a,b);

export function roleFor(req,env) {
  const token=req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if(!token)return;
  const hash=digest(token);
  const grants=JSON.parse(env.GRANTS);
  return ["admin","web","desktop","iphone"].find(role=>grants[role]?.hash===hash && grants[role].until>Date.now());
}
export async function read(req){
  const max=65536;
  if(!req.body||Number(req.headers.get("content-length"))>max)throw new Fault(413,"request_too_large");
  const chunks=[];
  let n=0;
  for await(const chunk of req.body){
    n+=chunk.length;
    if(n>max)throw new Fault(413,"request_too_large");
    chunks.push(chunk);
  }
  let value;
  try{value=JSON.parse(Buffer.concat(chunks));}catch{throw new Fault(400,"invalid_json");}
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Fault(400,"invalid_request");
  return value;
}

export function storeFor(ctx,env,provider,tenant){
  const {storage}=ctx,db=database(storage.sql);
  const key=Buffer.from(env.STORE_KEY,"base64");
  if(key.length!==32)throw Error("configuration");
  const tag=(...v)=>createHmac("sha256",key).update(JSON.stringify(v)).digest("hex");
  db.exec("CREATE TABLE IF NOT EXISTS account_deletions(owner TEXT PRIMARY KEY);"+
    "CREATE TABLE IF NOT EXISTS mobile_threads(owner TEXT,id TEXT,title TEXT,updated INTEGER,PRIMARY KEY(owner,id));"+
    "CREATE TABLE IF NOT EXISTS mobile_turns(owner TEXT,thread TEXT,id TEXT PRIMARY KEY,prompt TEXT,answer TEXT,state TEXT,created INTEGER,"+
    "FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);"+
    "CREATE INDEX IF NOT EXISTS shop_timeline ON mobile_turns(owner,thread,created);"+
    "CREATE TABLE IF NOT EXISTS owner_binding(id INTEGER PRIMARY KEY CHECK(id=1),vault BLOB NOT NULL);"+
    "CREATE TABLE IF NOT EXISTS contact(endpoint TEXT PRIMARY KEY REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,challenge TEXT,until INTEGER,peer TEXT,chat TEXT);");
  const marker=db.prepare("SELECT vault FROM owner_binding WHERE id=1").get();
  const context=JSON.stringify(["shop-v1",env.ORIGIN,env.STORE_ID]);
  if(marker){
    if(open(key,context,marker.vault)!=="private")throw Error("configuration");
  }else db.prepare("INSERT INTO owner_binding VALUES(1,?)").run(seal(key,context,"private"));
  const ledger={db,tx:fn=>storage.transactionSync(fn),requireOpen:id=>{if(id!==owner)deny();}};
  db.exec("CREATE TABLE IF NOT EXISTS visitors(endpoint TEXT REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,chat TEXT,peer TEXT,seen INTEGER,PRIMARY KEY(endpoint,chat));");
  const publicInbox=env.INBOX_MODE==="direct";
  const peer=()=>db.prepare("SELECT c.* FROM contact c JOIN zalo_shops s ON s.endpoint=c.endpoint WHERE s.owner=?").get(owner);
  const httpForSlot=slot=>async(raw,init)=>{
    const url=new URL(raw);
    const method=url.pathname.split("/").at(-1);
    if(url.origin!=="https://bot-api.zaloplatforms.com" || url.search || url.hash || url.username || url.password ||
      !/^\/bot\d+:[a-zA-Z0-9_-]+\/(getMe|getWebhookInfo|setWebhook|testWebhook|deleteWebhook|sendMessage|sendPhoto)$/.test(url.pathname)||
      init.method!=="POST"||init.redirect!=="error")deny();
    if(method==="sendMessage"||method==="sendPhoto"){
      const photo=method==="sendPhoto";
      if(photo&&(!publicInbox||!(init.body instanceof FormData)||init.body.get("photo")?.type!=="image/png"))deny();
      const body=photo?{chat_id:init.body.get("chat_id"),text:init.body.get("caption")}:JSON.parse(init.body);
      const chat=tag("chat",body.chat_id);
      if(publicInbox){
        if(!db.prepare("SELECT 1 FROM visitors v JOIN zalo_shops s ON s.endpoint=v.endpoint WHERE s.owner=? AND s.slot=? AND s.phase='active' AND v.chat=? AND v.seen>?")
            .get(owner,slot,chat,Date.now()-604800000))deny();
      }else if(peer()?.chat!==chat)deny();
      if(!publicInbox)body.text="StartupBot · Ken · ĐƠN THỬ\n"+body.text+"\nKhông thu tiền hay giao hàng thật.";
      if(body.text.length>2000)deny();
      if(!photo)init={...init,body:JSON.stringify(body)};
    }
    if(tenant&&method==="setWebhook"){
      const body=JSON.parse(init.body);
      const row=current(slot);
      if(!row||body.url!==env.ORIGIN+"/hooks/zalo-shop/"+row.endpoint)deny();
      await tenant.bind(row.bot,row.endpoint,body.secret_token);
    }
    const res=await provider(raw,{...init,redirect:"manual"});
    if(res.status>=300&&res.status<400)deny();
    return res;
  };
  const shops=[{owner,slot:"main",limit:tenant?.limit??12,defaultLimit:tenant?.defaultLimit,
    allowPlan:tenant?.allowPlan===true,ownerPlan:!tenant&&publicInbox&&env.BOT_OWNER_PLAN==="1"}];
  const settings={mobileOrigin:env.ORIGIN,mobileAccountChat:true,zaloLive:true,commercialOnly:true,
    zaloInboxDesk:publicInbox,shopActive:id=>id===owner,zaloBackground:promise=>ctx.waitUntil(promise),
    zaloShop:{key,shops,accountPicker:!!tenant,parallel:tenant?.parallel??1,perSecond:tenant?.rate??(shops[0].ownerPlan?2:undefined)}};
  const channel=createShop({ledger,settings,httpForSlot,changed:()=>{}});
  // Cascading shop deletion and its retry record must commit in the same transaction.
  if(tenant)db.exec("CREATE TABLE IF NOT EXISTS pending_route_release(bot TEXT NOT NULL,endpoint TEXT PRIMARY KEY);"+
    "CREATE TRIGGER IF NOT EXISTS retire_shop_route AFTER DELETE ON zalo_shops BEGIN "+
    "INSERT OR IGNORE INTO pending_route_release VALUES(OLD.bot,OLD.endpoint); END;");
  async function releaseRoutes(){
    if(!tenant)return;
    for(const {bot,endpoint} of db.prepare("SELECT bot,endpoint FROM pending_route_release").all()){
      await tenant.release(bot,endpoint);
      db.prepare("DELETE FROM pending_route_release WHERE bot=? AND endpoint=?").run(bot,endpoint);
    }
  }
  const metadata="SELECT phase,since,endpoint,secret,bot FROM zalo_shops WHERE owner=?";
  const bySlot=db.prepare(metadata+" AND slot=?");
  const byEndpoint=db.prepare(metadata+" AND endpoint=?");
  const current=(slot="main")=>bySlot.get(owner,slot);
  const accepted=db.prepare("SELECT fingerprint FROM zalo_shop_incoming WHERE endpoint=? AND event=?");
  async function schedule(){
    const next=Date.now()+15000;
    const alarm=await storage.getAlarm();
    if(alarm===null||alarm>next)await storage.setAlarm(next);
  }
  async function hook(req,path,endpoint,receivedAt){
    const token=req.headers.get("x-bot-api-secret-token");
    const row=byEndpoint.get(owner,endpoint);
    if(row?.endpoint!==endpoint||!token||!same(row.secret,Buffer.from(digest(token),"hex")))deny();
    const payload=await read(req);
    const e=normalizedOfficialText(row.bot,payload);
    if(!e)return reply(200);
    const who=tag("sender",e.senderId,e.conversationId);
    if(publicInbox){
      if(!e.text.trim()||e.text.length>2000||!["active","paused"].includes(row.phase)||e.timestamp<Date.now()-900000||e.timestamp>Date.now()+60000)return reply(200);
      const erase=privacyRequest(normalizeOrderText(e.text));
      if(e.timestamp<row.since && !erase)return reply(200);
      // Only a committed event with the same content may bypass the transactional check.
      const {hash,fingerprint}=eventReceipt(e);
      const old=accepted.get(endpoint,hash);
      if(old)return old.fingerprint===fingerprint?reply(200):reply(409,{error:{code:"event_changed"}});
      const chat=tag("chat",e.conversationId);
      const known=db.prepare("SELECT peer FROM visitors WHERE endpoint=? AND chat=?").get(endpoint,chat);
      if(known&&known.peer!==who)return reply(200);
      if(!erase&&!known&&db.prepare("SELECT count(*) n FROM visitors WHERE endpoint=?").get(endpoint).n>=5000)return reply(503);
      if(!erase)db.prepare("INSERT INTO visitors VALUES(?,?,?,?) ON CONFLICT(endpoint,chat) DO UPDATE SET seen=excluded.seen")
        .run(endpoint,chat,who,Date.now());
    }else{
      const p=peer();
      if(!p||p.endpoint!==endpoint)return reply(200);
      if(!p.peer){
        const parts=/^([A-Z0-9-]{20,64})\s+(.+)$/u.exec(e.text.trim());
        if(row.phase!=="active"||!parts||p.until<Date.now()||e.timestamp<Math.max(row.since,Date.now()-600000)||
            e.timestamp>Date.now()+60000||tag("challenge",parts[1])!==p.challenge)return reply(200);
        if(!db.prepare("UPDATE contact SET peer=?,chat=? WHERE endpoint=? AND peer IS NULL AND challenge=?")
          .run(who,tag("chat",e.conversationId),endpoint,p.challenge).changes)return reply(200);
      }else if(who!==p.peer)return reply(200);
      const match=/^([A-Z0-9-]{20,64})\s+(.+)$/u.exec(e.text.trim());
      if(match&&tag("challenge",match[1])===p.challenge)payload.message.text=match[2];
    }
    await schedule();
    const body=Buffer.from(JSON.stringify(payload));
    const request={receivedAt,method:"POST",url:path,headers:{"x-bot-api-secret-token":token,"content-type":"application/json"},
      async *[Symbol.asyncIterator](){yield body;}};
    let result;
    await channel.webhook(request,path,(status,data)=>{result=reply(status,data);});
    return result;
  }
  async function execute(req,role,session,body){
    const b=body??await read(req);
    const check=()=>{if(!role||(tenant?!session:roleFor(req,env)!==role))deny();};
    check();
    if(!publicInbox&&b.action==="arm"&&role==="admin"){
      const row=current();
      if(row?.phase!=="active"||peer()?.peer||!/^SB-[A-F0-9]{24}$/.test(b.challenge))deny();
      db.prepare("INSERT OR REPLACE INTO contact(endpoint,challenge,until) VALUES(?,?,?)")
        .run(row.endpoint,tag("challenge",b.challenge),Date.now()+600000);
      return reply(200,{armed:true});
    }
    if(b.action==="status")return reply(200,{phase:current()?.phase??"off",mode:publicInbox?"direct":"private",paired:!!peer()?.peer});
    if(!allowedAction(role,b.action) || (b.writeOff===true && role!=="admin"))deny();
    // Printer heartbeats require admin access but never enqueue Zalo delivery.
    if(!readers.has(b.action) && !["posClaim","posVerify"].includes(b.action))await schedule();
    if(tenant && ["disconnect","activate","begin","reconnect"].includes(b.action))await releaseRoutes();
    const result=await channel.execute(owner,session??role,b,check);
    if(tenant && b.action==="disconnect" && result.phase==="off"){
      try{await releaseRoutes();}catch{await schedule();}
    }
    if(role==="admin")return reply(200,{...result,canManage:true});
    return reply(200,{...result,canManage:false,answers:undefined,
      held:result.held && {...result.held,guide:undefined},
      tickets:result.tickets?.map(t=>({...t,check:undefined}))});
  }
  return {
    shutdown:()=>channel.shutdown(),
    async command(session,body){
      if(!tenant||!session)deny();
      try{
        if(["oaList","oaConnect","oaRefresh","oaDisconnect"].includes(body.action)){
          if(!tenant.active||!await tenant.active())deny();
          return reply(200,await oaProfile({db,key,scope:context,provider,active:tenant.active},body));
        }
        return await execute(null,"admin",session,body);
      }
      catch(e){return e instanceof Fault?reply(e.status,{error:{code:e.message}}):reply(503,{error:{code:"unavailable"}});}
    },
    async fetch(req,receivedAt=Date.now()){
      try{
        const path=new URL(req.url).pathname;
        const found=pathMatch.exec(path);
        if(found)return await hook(req,path,found[1],receivedAt);
        if(tenant)deny();
        return await execute(req,roleFor(req,env));
      }catch(e){
        if(e instanceof Fault)return reply(e.status,{error:{code:e.message}});
        return reply(503,{error:{code:"unavailable"}});
      }
    },
    async alarm(){
      try{await releaseRoutes();}catch{await schedule();return;}
      db.prepare("DELETE FROM visitors WHERE seen<?").run(Date.now()-604800000);
      channel.tick();
      const pending=db.prepare("SELECT 1 FROM zalo_shop_outbox WHERE status IN ('pending','sending') LIMIT 1").get();
      if(db.prepare("SELECT 1 FROM zalo_shops WHERE owner=? LIMIT 1").get(owner))await storage.setAlarm(Date.now()+(pending?60000:3600000));
    },
  };
}
