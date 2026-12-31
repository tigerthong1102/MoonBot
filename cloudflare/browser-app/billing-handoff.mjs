import {vault,readBody,fail,json} from './auth.mjs';
import catalog from '../billing-live/public-catalog.json' with {type:'json'};

const name='__Host-sb-order';
const app='https://app.startupbot.ai';
const ids=new Set(catalog.map(x=>x.name.toLowerCase()));
const keyPattern=/^[0-9a-f]{64}$/;
const site=req=>req.headers.get('sec-fetch-site');
const stale=()=>fail(401,'Reopen billing in the app');
const conflict=()=>fail(409,'Check the signed-in account');

function landing(request){
  if(![null,'none','same-origin'].includes(site(request)))return fail(403,'Open from the app');
  const vi=request.headers.get('accept-language')?.toLowerCase().startsWith('vi');
  const nonce=crypto.randomUUID(), t=(a,b)=>vi?a:b;
  return new Response(`<!doctype html><html lang="${vi?'vi':'en'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Startup AI Plan</title>
<style nonce="${nonce}">body{margin:0;display:grid;min-height:100svh;place-items:center;background:#f7faff;color:#111b3d;font:1rem/1.55 system-ui,sans-serif}main{margin:24px;max-width:28rem}strong{color:#3347b4;font-size:1.2rem}p{margin:6px 0;overflow-wrap:anywhere}</style></head>
<body><main><strong>StartupBot</strong><p id="state" role="status">${t('Đang mở trang thanh toán…','Opening billing…')}</p>
<noscript>${t('Bật JavaScript và mở lại từ ứng dụng.','Enable JavaScript and reopen billing from the app.')}</noscript></main>
<script nonce="${nonce}">
(async()=>{
 const code=location.hash.slice(1);
 history.replaceState(null,'','/billing/handoff');
 if(!/^[a-f0-9]{64}$/.test(code))throw Error();
 const r=await fetch('/billing/handoff',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'Content-Type':'application/json'},body:JSON.stringify({code}),signal:AbortSignal.timeout(15000)});
 if(r.status===409){
   document.getElementById('state').textContent=${JSON.stringify(t('Trình duyệt đang dùng tài khoản khác. Hãy kiểm tra tài khoản rồi mở lại từ ứng dụng.','Your browser is using another account. Check the account and reopen billing from the app.'))};
   return;
 }
 if(!r.ok)throw Error();
 const {path}=await r.json();
 if(typeof path!=='string'||!path.startsWith('/billing?'))throw Error();
 location.replace(path);
})().catch(()=>{document.getElementById('state').textContent=${JSON.stringify(t('Liên kết này đã hết hạn hoặc không dùng được. Hãy mở lại từ Gói và thanh toán trong ứng dụng.','This link has expired or is unavailable. Reopen Plan & billing in the app.'))}});
</script></body></html>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'private, no-store',
    'referrer-policy':'no-referrer','x-robots-tag':'noindex, nofollow','x-content-type-options':'nosniff',
    'cross-origin-opener-policy':'same-origin','content-security-policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'" }});
}

// The browser's regular login is never issued or replaced here. Keep a second,
// short-lived, HttpOnly checkout cookie pinned to this browser account and
// this order. A stale tab's public flow ID cannot spend a newer tab's grant.
export async function billingHandoff(request,env,action){
  const u=new URL(request.url);
  if(u.origin!==app||u.search||request.headers.has('authorization')||request.headers.has('upgrade'))return fail(404,'Not found');
  if(action==='claim'&&request.method==='GET')return landing(request);
  if(request.method!=='POST'||request.headers.get('origin')!==app||
     ![null,'same-origin'].includes(site(request))||request.headers.get('content-type')!=='application/json')return fail(403,'Invalid request');
  if(!env.WEB_SECRET||!env.ACCOUNT_PLANS)return fail(503,'Billing unavailable');
  const body=await readBody(request,action==='claim'?128:8192);
  if(!body)return fail(400,'Invalid request');
  const box=vault(env,request);
  const web=await box.get('__Host-sb-web');
  if(web&&(web.temporary||!web.userId||!web.id))return conflict();
  const user=web?.userId??null;
  const ip=request.headers.get('cf-connecting-ip')||'unknown';
  if(action==='claim'){
    if(Object.keys(body).length!==1||typeof body.code!=='string'||!keyPattern.test(body.code))return stale();
    if(!(await env.LOGIN.limit({key:'checkout/'+ip})).success)return fail(429,'Try later');
    const link=await env.ACCOUNT_PLANS.claimCheckout(body.code,user);
    if(link?.conflict)return conflict();
    if(!link||!keyPattern.test(link.proof)||!Number.isSafeInteger(link.ends)||link.ends<=Date.now()||
       !['en','vi'].includes(link.lang))return stale();
    const id=crypto.randomUUID();
    const params=new URLSearchParams({lang:link.lang,entry:'native',flow:id});
    if(ids.has(link.target))params.set('plan',link.target);
    else if(['billing','credits'].includes(link.target))params.set('view',link.target==='billing'?'invoices':'credits');
    else return stale();
    const expiry=Math.min(link.ends,Date.now()+600000,web?.exp??Infinity);
    return box.set(json({path:'/billing?'+params}),name,
      {proof:link.proof,id,user,sid:web?.id??null},Math.ceil((expiry-Date.now())/1000),expiry);
  }
  const receipt=await box.get(name);
  if(!receipt||receipt.id!==request.headers.get('x-startupbot-session')||receipt.user!==user||
     receipt.sid!==(web?.id??null)||!keyPattern.test(receipt.proof))return stale();
  if(!(await env.MUTATE.limit({key:'checkout/'+ip})).success)return fail(429,'Try later');
  if(request.signal.aborted||receipt.exp<=Date.now())return stale();
  const response=await env.ACCOUNT_PLANS.linkedOrder(receipt.proof,user,action,body,receipt.exp);
  const bytes=await response.arrayBuffer();
  // Preserve the result of an order accepted before expiry. Never discard a
  // successful payment action and prompt the customer to submit it again.
  if(receipt.exp<=Date.now() && !['checkout','manage'].includes(action))return stale();
  return new Response(bytes,response);
}
