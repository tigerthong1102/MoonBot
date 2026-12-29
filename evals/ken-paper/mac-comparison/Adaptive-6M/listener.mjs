// Read the existing trial's atomic files. No broker writer, no duplicate scheduler, no market subscription.
import assert from 'node:assert/strict'
import {watch,existsSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {profile,dir,home,readOnly} from './policy.mjs'
import {init,startReview,settleReview} from './daily.mjs'
import {pollMarket} from './events.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {utc,inWindow} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {checkMarket,reviewKey} from './review.mjs'
import {quoteHealth,observe,newsSlot,checkNews} from './continuity.mjs'
import {update as refreshNews} from '../Briefing-6M/news.mjs'
import {publish} from './status.mjs'
process.umask(0o077)
const until=Date.parse('2027-06-22T00:00:00Z')
if(Date.now()>=until)process.exit(0)
const pidfile=join(dir,'listener.pid')
if(existsSync(pidfile)){
 const pid=Number(readFileSync(pidfile,'utf8'))
 assert(Number.isSafeInteger(pid)&&pid>0)
 try{process.kill(pid,0);throw Error('Comparison worker already running')}
 catch(e){if(e.code!=='ESRCH')throw e}
 unlinkSync(pidfile)
}
writeFileSync(pidfile,String(process.pid),{flag:'wx'})
process.on('exit',()=>{try{unlinkSync(pidfile)}catch{}})
const output=storage(dir),feed=readOnly(join(home,'Intraday'))
const active=['crypto','us'].map(profile)
const began=Date.now()
function warn(c,stage,error){
 const issue={at:Date.now(),stage,error:String(error.code??error.name).slice(0,48)}
 const previous=c.alert
 if(!previous||previous.stage!==stage||issue.at-previous.at>1800000){
  console.error(new Date().toISOString(),c.kind,stage,issue.error,error.stack?.split('\n').find(x=>x.includes('Adaptive-6M/'))?.slice(-82))
  c.store.put('warning.json',issue)
 }
 c.alert=issue
}
function once(c,slot,fn){
 if(c[slot])return
 c[slot]=true
 Promise.resolve().then(fn).then(()=>{if(c.alert?.stage===slot)delete c.alert}).catch(e=>warn(c,slot,e)).finally(()=>{c[slot]=false;refresh=true})
}
let refresh=true,updated=0,checked=0
for(const c of active){
 init(c,began)
 const s=c.store.get('intraday.json'),entry=s.history.at(-1)
 if(entry?.status==='blocked'&&entry.error&&c.store.has('warning.json')){
  const prior=c.store.get('warning.json')
  if(prior.stage==='event'&&prior.at>=entry.at&&prior.at<=began)c.alert=prior
 }
 if(entry?.status==='checking'){
  entry.status='interrupted'
  entry.reason='Interrupted during the last run. No replay.'
  c.store.put('intraday.json',s)
  warn(c,'interrupted',new Error())
 }
 const changed=()=>{c.dirty=true}
 c.dirty=true
 for(const root of [c.src.root,c.live.root]){
  watch(root,(_,file)=>{if(!file||/(ledger|journal|_research|_close|_book|_input)\.json$/.test(file))changed()})
 }
}
function daily(c,now){
 const day=utc(now)
 if(!c.review&&c.src.has(day+'_research.json')&&!c.store.has('review_'+day+'.json')&&inWindow(c.seed,now)){
  once(c,'review',async()=>{await startReview(c,now);c.dirty=true})
 }
 if(!c.review&&settleReview(c,now))refresh=true
}
function pump(){
 const now=Date.now()
 if(now>=until&&!active.some(c=>c.review||c.event||c.mark||c.news||c.screen))process.exit(0)
 const regular=now-checked>=15000
 if(regular)checked=now
 for(const c of active){
  if(!c.dirty&&!regular)continue
  if(c.seed.market==='crypto'&&utc(now)>c.seed.end)continue
  c.dirty=false
  if(now>=until)continue
  try{
   if(c.kind==='us'&&newsSlot(now)&&c.newsSlot!==newsSlot(now)&&!c.owner().paused){
    c.newsSlot=newsSlot(now)
    once(c,'news',()=>checkNews(c.store,now,refreshNews))
   }
  }catch(e){warn(c,'news',e)}
  try{if(regular&&inWindow(c.seed,now))observe(c,feed.get('pulse.json'),now)}catch(e){warn(c,'observation',e)}
  if(regular&&!c.screen&&!c.review&&!c.event&&now>=(c.nextScreen??0)){
   c.nextScreen=now+60000
   try{
    const key=reviewKey(c,now)
    if(key&&!c.store.has(key)&&!c.owner().paused){
     c.nextScreen=now+10*60000
     once(c,'screen',()=>checkMarket(c,now,key))
    }
   }catch(e){warn(c,'screen',e)}
  }
  pollMarket(c,now,{daily,feed,once,warn})
 }
 if(refresh||now-updated>30000){
  updated=now;refresh=false
  let source
  try{source=feed.get('pulse.json')}catch{}
  const stamp=Date.now()
  const status={at:stamp,since:began,pid:process.pid,mode:'simulation-only',
   markets:active.map(c=>({market:c.kind,quotes:quoteHealth(c,source,stamp,inWindow(c.seed,stamp)),daily:!!c.review,intraday:!!c.event,mark:!!c.mark,news:!!c.news,screen:!!c.screen,alert:c.alert??null}))}
  output.put('pulse.json',status)
  try{publish(active,output,status)}catch(e){warn(active[0],'output',e)}
 }
}
pump()
setInterval(pump,1000)
