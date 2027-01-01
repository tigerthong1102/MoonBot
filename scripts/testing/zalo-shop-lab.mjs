import {renderTransfer,qrPng} from "../../apps/ai-pilot/zalo-payment.mjs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { shopFixture } from "./zalo-shop-fixture.mjs";
import { readObject } from "../../apps/ai-pilot/request-body.mjs";

process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT="1";
process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT="1";
const apiDemo=process.argv.includes("--api");
const {f,call,hook,event,rawEvent,bot,command,west}=await shopFixture({label:"Bếp Mây",...(apiDemo?{token:undefined}:{})},true,{
  fee:17000,products:[{name:"Xoài cát",price:48000,limit:40,unit:"kg"},{name:"Cải thìa",price:36000,limit:20,unit:"kg"}],
});
const prefix="/"+randomBytes(24).toString("base64url")+"/";
const page=await (await fetch(f.url+"/mobile?lang=vi")).text();
const dialog=page.slice(page.indexOf('<dialog id="zaloPanel"'),page.indexOf("</dialog>")+9);
const css=page.slice(page.indexOf("<style>"),page.indexOf("</style>")+8);
// Reserved invalid bank and account. Valid structure to exercise local scanning with no bank access.
const demo=qrPng(renderTransfer("00020101021138520010A000000727012200060000000108TESTONLY0208QRIBFTTA53037045802VN63046DEB"));
const html='<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
  '<title>StartupBot · Bếp Mây giả lập</title><link rel="stylesheet" href="skin.css">'+css+
  '<style>body{margin:0;background:var(--color-app);color:var(--color-ink);font:16px/1.55 system-ui}'+
  'main{max-width:46rem;margin:auto;padding:1rem 1.3rem 4rem}h1{font-size:1.6rem;margin:.35rem 0}'+
  'article{padding:1rem 0;border-top:1px solid var(--color-hairline)}button,input,select{font:inherit;background:var(--color-control);color:inherit;'+
  'border:1px solid var(--color-hairline);border-radius:.75rem;min-height:44px;padding:.45rem .75rem;max-width:100%;box-sizing:border-box;cursor:pointer}'+
  '#labText,#ownerText{flex:1;min-width:9rem}#owner{margin-block:.5rem}main>details{margin-top:1rem}main>details summary{min-height:44px;cursor:pointer}#zaloShop{max-width:100%;color:var(--color-app);background:var(--color-ink)}'+
  '#labConsent{vertical-align:middle;width:22px;height:22px;min-height:22px;margin:8px}#labFeed p{white-space:pre-line;border-bottom:1px solid var(--color-hairline);padding-block-end:.6rem;overflow-wrap:anywhere}'+
  '#labFeed img{display:block;margin:13px auto 5px;max-width:100%;height:auto}#zaloTitle::before{content:"Thử · "}#labHint{color:var(--color-ink-secondary)}[hidden]{display:none!important}</style>'+
  '<main><strong>StartupBot · Mô phỏng ngoại tuyến</strong><h1>'+(apiDemo?'Kết nối Zalo Bot API':'Quản lý hai cửa hàng')+'</h1>'+
  (apiDemo?'<p id="demoApi">Bấm <strong>＋ Kết nối Zalo</strong>, chọn <strong>Dùng mã mẫu</strong> và xác nhận cửa hàng. Đừng nhập mã thật.</p>':'')+
  '<p>Chỉ dùng dữ liệu mẫu. Bản thử trên máy không gửi tin ra Zalo và xóa ca khi dừng.</p>'+
  '<p><label>Cửa hàng mẫu <select id="labBranch"><option value="main">Bếp Mây</option><option value="west">Tiệm Cam</option></select></label></p><button id="zaloShop" type="button">＋ Kết nối Zalo</button><p id="labHint">Bấm kết nối và đồng ý. Trong Sổ ca, ghép bếp hoặc kho và bên giao hàng. Người nhận mẫu tự nhập mã. Xác nhận đúng người, đóng sổ rồi bấm từng bước. Chọn cửa hàng thứ hai để thử tổng hợp tiền.</p>'+
  '<p><a href="test-only.png" download="QR-thu-khong-thanh-toan.png">Tải QR giả lập</a> · Chọn ảnh này trong Sổ ca → QR chuyển khoản. Mã thử không dùng để chuyển tiền.</p>'+
  '<details><summary>Ra lệnh cho Ken trong StartupBot</summary><form class="controls" id="owner"><input id="ownerText" aria-label="Yêu cầu của chủ cửa hàng" maxlength="120" value="Ken ơi, cài Zalo vào giúp mình nhé"><button>Thực hiện</button></form><p id="ownerHint" role="status">Thử “Doanh thu hôm nay”, “Công nợ tháng này” hoặc “Xuất sổ Zalo ra Excel”.</p></details>'+
  '<article><strong>Nhắn thử trên Zalo</strong><p><label><input type="checkbox" id="labConsent" checked> Khách mẫu gửi kèm lời đồng ý xử lý đơn</label></p><p class="controls"><select id="actor" aria-label="Người nhắn"><option value="guest">Khách</option><option value="kitchen">Bếp</option><option value="driver">Bên giao hàng</option></select>'+
  '<input id="labText" maxlength="500" aria-label="Tin nhắn mẫu" value="2 cơm gà"><button id="labSend">Gửi thử</button></p>'+
  '<div class="controls"><button id="labStep">Bước tiếp theo</button><button id="labBurst">Thử 100 khách</button></div><p id="labStatus" role="status"></p></article>'+
  '<article><strong>Phản hồi của bot</strong><section id="labFeed"></section></article></main>'+dialog+'<link rel="stylesheet" href="zalo-ui.css"><script type="module" src="lab.js"></script></html>';
const assets=new Map();
for(const path of ["skin.css","clipboard-write.js","pdf-engine.js","zalo-print.js","report-latin.woff2","report-vietnamese.woff2","zalo-pdf.js","zalo-xml.js","zalo-authorization.js","zalo-layout.js","zalo-layout-ui.js","zalo-office-logo.js","zalo-voucher.js","zalo-voucher-ui.js","zalo-payment-ui.js","zalo-share-ui.js","zalo-command.mjs","zalo-mark.mjs","zalo-statement-ui.js","zalo-ui.css","zalo-shop-ui.js","zalo-hub-ui.js","zalo-balances.js","zalo-inventory-ui.js","zalo-tickets-ui.js","zalo-priorities.js","zalo-edit-ui.js","zalo-language.js","zalo-files-ui.js","zalo-file-worker.js","zalo-books.js","sheet-reader.js"]) {
  const response=await fetch(f.url+"/mobile/"+path);
  if (!response.ok) throw Error("Missing fixture asset");
  assets.set(path,path.endsWith(".woff2")?Buffer.from(await response.arrayBuffer()):await response.text());
}
assets.set("lab.js",readFileSync(new URL("./zalo-shop-lab.js",import.meta.url),"utf8"));
let origin;
const bursts=new Set();
const server=createServer(async(req,res)=>{
  const reply=(status,content,type="application/json")=>{
    res.writeHead(status,{"content-type":type+"; charset=utf-8","cache-control":"no-store","referrer-policy":"no-referrer",
      "x-content-type-options":"nosniff","content-security-policy":"default-src 'none'; img-src data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"});
    res.end(typeof content==="string" || Buffer.isBuffer(content)?content:JSON.stringify(content));
  };
  if (req.headers.host!==new URL(origin).host || !req.url.startsWith(prefix)) return reply(404,{});
  const route=req.url.slice(prefix.length);
  if (req.method==="GET" && route==="test-only.png") return reply(200,demo,"image/png");
  if (req.method==="GET" && !route) return reply(200,html,"text/html");
  if (req.method==="GET" && assets.has(route)) return reply(200,assets.get(route),route.endsWith(".css")?"text/css":route.endsWith(".woff2")?"font/woff2":"application/javascript");
  if (req.method!=="POST" || req.headers.origin!==origin || req.headers["content-type"]!=="application/json") return reply(403,{});
  try {
    const b=await readObject(req,73728);
    const slot=b.slot==="west"?"west":"main";
    const target=slot==="west"?west:bot;
    const send=(actor,text)=>hook((actor==="guest" && (b.consent===false || /^(đồng ý|dừng bot|không đồng ý)$/iu.test(text.trim()))?rawEvent:event)(actor,text),target.secret,target);
    const sync=()=>command("sync",{slot});
    if (route==="zalo-shop") {
      if (b.token!==undefined && b.token!==target.id+":synthetic-only") return reply(400,{error:{code:"invalid-token"}});
      const response=await call({...b,slot});
      const data=await response.json();
      if (response.ok && b.action==="invite" && data.code) {
        await send(b.role,data.code);
        return reply(200,await sync());
      }
      return reply(response.status,data);
    }
    if (route!=="lab") return reply(404,{});
    const row=await sync();
    if (b.kind==="send" && row.phase==="active" && ["guest","driver","kitchen"].includes(b.actor) &&
        typeof b.text==="string" && b.text.length<=500 && (b.actor==="guest" || row.roles.includes(b.actor))) {
      await send(b.actor,b.text);
    } else if (b.kind==="burst" && !bursts.has(slot) && row.phase==="active") {
      bursts.add(slot);
      for(let i=0;i<100;i++) await send("buyer"+i,slot==="west"?"250g xoài cát tự lấy":"1 cơm gà tự lấy");
    } else if (b.kind!=="sync") return reply(409,{});
    const next=await sync(),burst=bursts.has(slot);
    const feed=await Promise.all(target.sent.slice(-12).reverse().map(async({chat_id,text,photo})=>({
      chat_id,text,image:photo?Buffer.from(await photo.arrayBuffer()).toString("base64"):undefined
    })));
    return reply(200,{phase:next.phase,roles:next.roles,order:next.orders?.find(o=>o.customer==="Khách 1" && !burst),
      count:next.orders?.length ?? 0,burst,feed,models:f.generations.length});
  } catch {reply(400,{});}
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
origin="http://127.0.0.1:"+server.address().port;
const url=origin+prefix;
console.log("Bếp Mây · Mô phỏng trên máy\n"+url+"\nNhấn Control + C để dừng. Phiên tự đóng sau 1 giờ.");
if (process.platform==="darwin" && process.argv.includes("--open")) spawn("/usr/bin/open",[url],{stdio:"ignore"});
let stopped=false;
async function stop(){
  if(stopped) return;
  stopped=true;
  await new Promise(done=>server.close(done));
  await f.close();
}
for (const key of ["SIGINT","SIGTERM","SIGHUP"]) process.once(key,stop);
setTimeout(stop,3600000).unref();
