import {createHash,randomBytes} from 'node:crypto';
import {open,seal} from '../../apps/ai-pilot/ledger-seal.mjs';
import catalog from './public-catalog.json' with {type:'json'};
import {admitted,json} from './access.mjs';
import {customerForAccount} from './customer.mjs';

const targets = new Set([...catalog.map(p=>p.name.toLowerCase()),'credits','billing']);
const validKey = key=>typeof key==='string' && /^[0-9a-f]{64}$/.test(key);
const digest = text=>createHash('sha256').update(text).digest('hex');
const randomKey = ()=>randomBytes(32).toString('hex');
const ledger = env=>env.MONTHLY.getByName('monthly-v1');
const issuer = 'https://startupbot-accounts.startupbot-pilot-038904.workers.dev/v1/me';
const lifetime = 10*60*1000;

export async function issueHandoff(env,user,token,body){
  if(!body || typeof body!=='object'||Object.keys(body).length!==2 ||
     !targets.has(body.target)||!['en','vi'].includes(body.lang))return json({error:'selection'},400);
  if(!env.MONTHLY||!env.SEAL||!admitted(env,user.email))return json({error:'unavailable'},503);
  const code=randomKey();
  const ok=await ledger(env).issueLink(digest(code),{id:user.id,email:user.email,token,target:body.target,lang:body.lang});
  if(!ok)return json({error:'wait'},429);
  return json({code});
}

// Only the billing DO can open the issuer credential. Store a digest of the
// link for up to one minute, then atomically replace it with a different key.
// Nothing in the URL is a native bearer or a reusable browser credential.
export function handoffStore(storage,secret){
  const sql=storage.sql;
  // Alarm cleanup must never depend on the presence of an optional credential.
  const master=()=>Buffer.from(secret,'base64');
  const context=key=>'native-checkout/v1/'+key;
  const pack=(key,grant)=>seal(master(),context(key),JSON.stringify(grant)).toString('base64url');
  const unpack=(key,row)=>JSON.parse(open(master(),context(key),Buffer.from(row.data,'base64url')));
  function clean(now){
    sql.exec('CREATE TABLE IF NOT EXISTS native_checkout (key TEXT PRIMARY KEY, owner TEXT NOT NULL, phase TEXT NOT NULL, untilMs INTEGER NOT NULL, data TEXT NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS native_checkout_expiry ON native_checkout(untilMs)');
    sql.exec('CREATE INDEX IF NOT EXISTS native_checkout_owner ON native_checkout(owner)');
    sql.exec('DELETE FROM native_checkout WHERE untilMs<=?',now);
    return sql.exec('SELECT MIN(untilMs) AS next FROM native_checkout').toArray()[0]?.next??null;
  }
  return {
    clean,
    issue(key,grant,now){
      return storage.transactionSync(()=>{
        clean(now);
        const owner=digest(grant.id);
        const count=sql.exec('SELECT count(*) AS n FROM native_checkout WHERE owner=? AND phase=?',owner,'link').toArray()[0].n;
        if(count>=10)return false;
        sql.exec('INSERT INTO native_checkout VALUES(?,?,?,?,?)',key,owner,'link',now+60000,pack(key,grant));
        return true;
      });
    },
    exchange(key,session,now){
      return storage.transactionSync(()=>{
        clean(now);
        const row=sql.exec('SELECT * FROM native_checkout WHERE key=? AND phase=?',key,'link').toArray()[0];
        if(!row)return null;
        const grant=unpack(key,row);
        const ends=now+lifetime;
        sql.exec('UPDATE native_checkout SET key=?,phase=?,untilMs=?,data=? WHERE key=?',
          session,'order',ends,pack(session,grant),key);
        return {...grant,ends};
      });
    },
    read(key,now){
      const row=sql.exec('SELECT * FROM native_checkout WHERE key=? AND phase=? AND untilMs>?',key,'order',now).toArray()[0];
      return row?{...unpack(key,row),ends:row.untilMs}:null;
    },
  };
}

async function verify(env,grant,browserUser){
  if(!grant || grant.ends<=Date.now() || (browserUser!==null&&browserUser!==grant.id))return null;
  const response=await env.ACCOUNTS.fetch(issuer,{method:'GET',headers:{Authorization:grant.token},
    redirect:'manual',signal:AbortSignal.timeout(10000)});
  if(!response.ok)return null;
  const {user}=await response.json();
  if(grant.ends<=Date.now()||user?.id!==grant.id||user.emailVerified!==true||user.email!==grant.email||
      !admitted(env,user.email))return null;
  return {id:user.id,email:user.email,emailVerified:true};
}

export async function claimHandoff(env,code,browserUser){
  if(!validKey(code))return null;
  const proof=randomKey();
  const grant=await ledger(env).swapLink(digest(code),digest(proof));
  if(!grant)return null;
  if(browserUser!==null&&grant.id!==browserUser)return {conflict:true};
  if(!await verify(env,grant,browserUser))return null;
  return {proof,ends:grant.ends,target:grant.target,lang:grant.lang};
}

function permits(target,action,input){
  if(!input||typeof input!=='object'||Array.isArray(input))return false;
  if(target==='credits')return input.credit===true&&!Object.hasOwn(input,'plan')&&['session','checkout'].includes(action);
  if(Object.hasOwn(input,'credit'))return false;
  if(target==='billing')return (action==='session'&&!input.plan)||(action==='invoice'&&!Object.hasOwn(input,'plan'));
  return targets.has(target)&&input.plan===target&&['session','checkout','manage'].includes(action);
}

export async function nativeCustomer(env,proof,browserUser,action,input,deadline){
  if(!validKey(proof)||!Number.isSafeInteger(deadline)||deadline<=Date.now())return json({error:'expired'},401);
  const grant=await ledger(env).readLink(digest(proof));
  if(!grant)return json({error:'expired'},401);
  if(!permits(grant.target,action,input))return json({error:'selection'},403);
  // A matching browser login may expire earlier than the app-issued grant.
  const order={...grant,ends:Math.min(grant.ends,deadline)};
  const again=()=>verify(env,order,browserUser);
  const user=await again();
  if(!user)return json({error:'expired'},401);
  return customerForAccount(env,action,user,input,again,again);
}

// One alarm services monthly reconciliation and link expiry. Read both the
// current alarm and the next expiry after tick, which can wait on a provider.
// Do not yield between the final expiry read and scheduling the next alarm.
export async function scheduleMonthly(storage,tick,clean){
  const fallback=Date.now()+60000;
  await storage.setAlarm(fallback);
  let tickDue=fallback;
  try{
    tickDue=await tick();
  }finally{
    const planned=await storage.getAlarm();
    const expiry=clean(Date.now());
    const deadlines=[tickDue,expiry,planned===fallback?null:planned].filter(n=>n!=null);
    if(!deadlines.length)await storage.deleteAlarm();
    else await storage.setAlarm(Math.min(...deadlines));
  }
}
