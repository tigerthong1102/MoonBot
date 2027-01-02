import {createHash} from 'node:crypto';
import {fileEnvelopeBytes} from '../../apps/ai-pilot/commercial/plan-files.mjs';
import {draftBytes} from '../../apps/ai-pilot/commercial/pass-chat.mjs';
import {open,seal} from '../../apps/ai-pilot/ledger-seal.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const base="https://startupbot-accounts.startupbot-pilot-038904.workers.dev";
export const json=(v,status=200,cookie)=>Response.json(v,{status,headers:{'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...(cookie?{'Set-Cookie':cookie}:{})}});
const name='__Host-StartupBotBilling';
const flags='; Path=/; SameSite=Strict; Secure; HttpOnly';
const denied=()=>json({error:'denied'},403);
export const approved='https://startupbot.ai';
const credentials='billing-only/1';
export const getSession=(env,req)=>{
 const cookie=req.headers.get('cookie')?.split(/;\s*/).find(s=>s.startsWith(name+'='))?.slice(name.length+1);
 if(!cookie)return null;
 try{
   const {expires,token}=JSON.parse(open(Buffer.from(env.SEAL,'base64'),credentials,Buffer.from(cookie,'base64url')));
   if(expires>Date.now()&&typeof token==='string'&&token.length<=1500)return token;
 }catch{}
 return null;
};
export async function limited(req,max){
 if(+req.headers.get('Content-Length')>max)throw Error('too_large');
 const reader=req.body?.getReader();let size=0;const chunks=[];
 if(reader)while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('too_large')}chunks.push(value)}
 return Buffer.concat(chunks);
}
export function admitted(env,email,action){
 if(typeof email!=='string'||email.length>320||!/^[^\s@]+@[^\s@]+$/.test(email.trim()))return false;
 const {invite}=JSON.parse(env.PRIVATE_CONFIG);
 const old=[invite,env.PRO_INVITE].includes(sha(email.trim().toLowerCase()));
 if(old&&(!action||action==='login'||action==='verify'||env.ENROLL==='invited'))return true;
 // The accounts service authenticates the user. Only the monthly ledger
 // authorizes checkout. Servicing mode allows existing users to read invoices.
 return !!(env.MONTHLY&&env.MONTHLY_CONFIG&&['open','servicing'].includes(env.MONTHLY_ENROLL));
}
export async function handle(req,env,stub,action){
 if(req.method!=='POST'||req.headers.get('origin')!==approved||req.headers.get('content-type')!=='application/json'||!['same-origin',null].includes(req.headers.get('sec-fetch-site')))return denied();
 const body=JSON.parse((await limited(req,action==='draft'?draftBytes:8192)).toString('utf8'));
 const issuer=async(path,info,token)=>{
   const headers={'Content-Type':'application/json','x-inbox-language':body.language==='en'?'en':'vi'};
   if(token)headers.Authorization='Bearer '+token;
   const ip=req.headers.get('cf-connecting-ip');if(ip)headers['cf-connecting-ip']=ip;
   return env.ACCOUNTS.fetch(base+path,{method:info?'POST':'GET',headers,body:info?JSON.stringify(info):undefined,redirect:'manual'});
 };
 const identity=async token=>{
  const r=await issuer('/v1/me',undefined,token); if(!r.ok)return null;
  const {user}=await r.json();
  if(!user?.id||user.emailVerified!==true||!admitted(env,user.email))return null;
  return {id:user.id,email:user.email,emailVerified:true};
 };
 if(['start','register','login','verify'].includes(action)){
  const mail=String(body.email||'').trim().toLowerCase();
  if(!admitted(env,mail,action))return denied();
  if(action==='start'){
   const r=await issuer('/api/auth/email-otp/send-verification-otp',{email:mail,type:'sign-in'});
   if(r.status===429)return json({error:'wait'},429);
   return r.ok?json({sent:true}):denied()
  }
  if(action==='register'&&(!/^\d{8}$/.test(body.code)||typeof body.password!=='string'||Array.from(body.password).length<15||body.password.length>128))return json({error:'signup'},400);
  if(action==='login'&&(typeof body.password!=='string'||body.password.length>128))return denied();
  if(action==='verify'&&(!/^[a-zA-Z0-9_-]{40}$/.test(body.challengeId)||!/^\d{6,8}$/.test(body.code)))return denied();
  const r=action==='register'?await issuer('/api/auth/sign-in/email-otp',{email:mail,otp:body.code,password:body.password}):action==='login'?await issuer('/api/auth/sign-in/email',{email:mail,password:body.password}):await issuer('/api/auth/two-factor/verify',{challengeId:body.challengeId,code:body.code});
  if(!r.ok)return r.status===429?json({error:'wait'},429):denied();
  const j=await r.json();
  if(j.challengeId&&['email-otp','totp'].includes(j.challenge))return json({challenge:j.challenge,challengeId:j.challengeId});
  const token=r.headers.get('set-auth-token');
  if(!token||!await identity(token))return denied();
  const cookie=seal(Buffer.from(env.SEAL,'base64'),credentials,JSON.stringify({token,expires:Date.now()+3600000})).toString('base64url');
  return json({ok:true},200,name+'='+cookie+flags+'; Max-Age=3600');
 }
 const token=getSession(env,req);
 if(action==='logout'){
  if(token)await issuer('/api/auth/sign-out',{},token).catch(()=>{});
  return json({ok:true},200,name+'='+flags+'; Max-Age=0');
 }
 if(!token)return json({error:'login'},401);
 const user=await identity(token);
 if(!user)return json({error:'login'},401);
 if(!['status','purchase','draft'].includes(action))return denied();
 if(action==='purchase'||sha(user.email.trim().toLowerCase())!==JSON.parse(env.PRIVATE_CONFIG).invite)return denied();
 const result=await stub.request(action,user,body);
 return result==null?denied():json(result);
}
export async function handleWebhook(req,stub){
 if(req.method!=='POST')return new Response(null,{status:405});
 const h={};
 for(const key of ['webhook-signature','webhook-id','webhook-timestamp']){
  const v=req.headers.get(key);if(!v||v.length>1024)return new Response(null,{status:401});h[key]=v;
 }
 let body;try{body=await limited(req,256*1024)}catch{return new Response(null,{status:413})}
 return new Response(null,{status:await stub.hook(body,h)});
}

export async function verifiedBuyer(req,env,action){
 const token=getSession(env,req);
 if(!token)return null;
 const r=await env.ACCOUNTS.fetch(base+'/v1/me',{method:'GET',headers:{Authorization:'Bearer '+token},redirect:'manual'});
 if(r.status===401||r.status===403)return null;
 if(!r.ok)throw Error('issuer_unavailable');
 const {user}=await r.json();
 if(!user?.id||user.emailVerified!==true||!user.email||!admitted(env,user.email))return null;
 const {id,email}=user;
 const raw=await limited(req,action==='draft'?fileEnvelopeBytes:8192);
 const body=JSON.parse(raw.toString('utf8'));
 if(!body?.attachments&&raw.length>draftBytes)throw Error('too_large');
 return {user:{id,email,emailVerified:true},body};
}
