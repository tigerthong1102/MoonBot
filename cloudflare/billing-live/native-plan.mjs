import {issueHandoff} from './native-handoff.mjs';
import {planForUser} from './app-plan.mjs';
import {draftBytes} from '../../apps/ai-pilot/commercial/pass-chat.mjs';
import {fileEnvelopeBytes} from '../../apps/ai-pilot/commercial/plan-files.mjs';
const headers={'cache-control':'private, no-store','X-Content-Type-Options':'nosniff'};
const reply=(value,status=200)=>Response.json(value,{headers,status});
const issuer='https://startupbot-accounts.startupbot-pilot-038904.workers.dev/v1/me';
export async function nativePlan(req,env,stub,action){
 const token=req.headers.get('authorization');
 if(req.method!=='POST'||req.headers.has('cookie')||req.headers.has('origin')||!/^Bearer [^\s,]{8,1500}$/.test(token??'')||
 !/^application\/json(?:; *charset=utf-8)?$/i.test(req.headers.get('content-type')??''))return reply({ready:false},401);
 if(!['status','draft','handoff'].includes(action))return reply({},404);
 try{
  const max=action==='draft'?fileEnvelopeBytes:8192;
  if(!req.body||Number(req.headers.get('content-length'))>max)return reply({},413);
  const id=await env.ACCOUNTS.fetch(issuer,{method:'GET',headers:{Authorization:token},redirect:'manual'});
  if(!id.ok)return reply({ready:false},[401,403].includes(id.status)?401:503);
  const {user}=await id.json();
  if(!user?.id||user.emailVerified!==true||typeof user.email!=='string')return reply({ready:false},403);
  const reader=req.body.getReader(),chunks=[];let size=0;
  while(true){const {value,done}=await reader.read();if(done)break;if((size+=value.length)>max){await reader.cancel();return reply({},413)}chunks.push(value)}
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!body?.attachments && (size>draftBytes || Number(req.headers.get('content-length'))>draftBytes))return reply({},413);
  if(action==='handoff')return await issueHandoff(env,user,token,body);
  const result=await planForUser(stub,{id:user.id,emailVerified:true,email:user.email},action,body,'native');
  if(result instanceof Response)return result;
  // Native clients clear a draft on definitive sign-out. Preserve the
  // unverified state while an already-paid grant is being reconciled.
  if(action==='status'&&!result.ready&&(result.paid||result.review||result.pending))return reply(result,503);
  return reply(result);
 }catch(e){return reply({ready:false},e?.message==='identity'?403:e?.message==='too_large'?413:503)}
}
