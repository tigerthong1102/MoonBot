import {hybrid} from './multi.mjs'
import {tokens} from './tokens.mjs'
import {extraTick} from './extended.mjs'
import assert from 'node:assert/strict'
import {watch,existsSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {root,key,fund,check} from './fund.mjs'
import {feed,saveClose,control,next,review,markNow} from './monitor.mjs'
import {finish} from './decision.mjs'
import {publish} from './status.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {inWindow,utc} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
process.umask(0o077)
const end=Date.parse('2027-06-22T00:00:00Z')
if(Date.now()>=end)process.exit(0)
const path=join(root,'listener.pid')
if(existsSync(path)){
 const pid=Number(readFileSync(path,'utf-8'))
 assert(Number.isSafeInteger(pid)&&pid>0)
 try{process.kill(pid,0);throw Error('Already active')}
 catch(e){if(e.code!=='ESRCH')throw e}
 unlinkSync(path)
}
writeFileSync(path,String(process.pid),{flag:'wx'})
process.on('exit',()=>{try{unlinkSync(path)}catch{}})
const x=tokens(),mix=hybrid()
x.baseDaily=mix.crypto.src
const active=[fund('us'),fund('crypto'),mix,x],out=storage(root),since=Date.now()
let released=0,refresh=true
function alarm(c,stage,e){
 const at=Date.now(),before=c.alerts[stage]
 if(before&&at-before.at<900000)return
 const issue={at,stage,code:e.code??e.name}
 c.alerts[stage]=issue
 console.error(new Date(at).toISOString(),c.kind,stage,issue.code,e.stack?.split('\n').find(l=>l.includes('Recovery-6M/'))?.slice(-85))
 c.store.put('warning.json',issue)
 refresh=true
}
function single(c,id,job){
 if(c[id])return
 c[id]=true
 job().then(()=>{delete c.alerts[id]}).catch(e=>alarm(c,id,e)).finally(()=>{
  c[id]=false
  c.dirty=true
  refresh=true
 })
}
for(const c of active){
 c.alerts={};c.dirty=true
 const s=c.store.get(key)
 check(c,s)
 if(s.pending){
  finish(c,{...s.pending,status:'interrupted',reason:'Processing interrupted. No replay.'})
  alarm(c,'interrupted',new Error())
 }
 for(const dir of (c.kind==='mixed'?[mix.us.src.root,mix.crypto.src.root,mix.us.live.root,mix.crypto.live.root]:c.kind==='tokens'?[x.baseDaily.root]:[c.src.root,c.live.root])){
  watch(dir,(_,name)=>{if(!name||/(ledger|journal|_research|_input|_close)\.json$/.test(name))c.dirty=true})
 }
}
function tick(c,now){
 if(c.active)return extraTick(c,now,single)
 const day=utc(now),s=c.store.get(key)
 if(!c.busy&&c.kind==='us')saveClose(c,s,now)
 if(!inWindow(c.seed,now))return
 const pulse=feed.get('pulse.json'),p=pulse.rows.find(x=>x.market===c.kind)
 if(now-pulse.at>90000||!p?.active||pulse.at>now){
  alarm(c,'signal',new Error())
 }else delete c.alerts.signal
 if(!c.mark&&(!c.busy||s.pending)&&now-s.marked>=30000&&now-(c.lastMark??0)>=20000&&(c.kind==='crypto'||s.day===day)){
  c.lastMark=now
  single(c,'mark',()=>markNow(c))
 }
 if(c.busy||c.mark||now<(c.retry??0))return
 const row=next(c,s,now,pulse,control(c))
 if(row){
  single(c,'busy',async()=>{
   try{await review(c,row)}
   catch(e){c.retry=Date.now()+45000;throw e}
  })
 }
}
function pump(){
 const now=Date.now()
 if(now>=end&&!active.some(c=>c.busy||c.mark))process.exit(0)
 for(const c of active){
  if(!c.dirty&&now-c.checked<12000)continue
  c.dirty=false;c.checked=now
  try{tick(c,now);delete c.alerts.tick}catch(e){alarm(c,'tick',e)}
 }
 if(now-released<30000&&!refresh)return
 refresh=false;released=now
 try{
  publish(active,out,now)
  delete active[0].alerts.publish
  out.put('pulse.json',{at:now,mode:'simulation-only',since,pid:process.pid,markets:active.map(c=>({kind:c.kind,busy:!!c.busy,mark:!!c.mark,alerts:c.alerts}))})
 }catch(e){alarm(active[0],'publish',e)}
}
pump()
setInterval(pump,1000)
