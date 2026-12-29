import {readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {priorSession,sessionAt} from '../Paper-6M-runtime-806269f174/evals/ken-paper/equities.mjs'
const day=86400000, step=300000
export function coverage(kind,s,now){
 if(kind!=='us'&&kind!=='mixed')return {missing:false}
 const session=sessionAt(now)
 const required=session.open||session.ended?session.day:priorSession(session.day)
 const confirmed=session.open?s.day:s.closed
 return {missing:confirmed!==required,required,confirmed:confirmed??null}
}
// Each saved model answer must have its own receipt. A cache hit must not
// create another charge, and an old or failed call cannot cover a later answer.
export function missingReceipts(root,history,calls,arm){
 if(!history.length)return false
 const receipted=new Set(),reviews=new Set()
 for(const r of calls){
  if(r.ok===false)continue
  const key=r.id+'_'+r.day
  reviews.add(key)
  receipted.add(key+'_'+r.stage+'.json')
 }
 const ids=new Set()
 for(const h of history){
  for(const id of arm?[arm]:h.intents?Object.keys(h.intents):['strong-both']){
   const key=id+'_'+(h.id??h.day)
   ids.add(key)
   const plan=h.intents?.[id]??h.plan
   if(plan&&plan.source!=='eligibility'&&h.review!==false&&!reviews.has(key))return true
  }
 }
 return readdirSync(root).some(name=>{
  const match=/^(.+)_(?:desk\d+|board\d+|challenge\d+|ceo|screen|researchLead)\.json$/.exec(name)
  return match&&ids.has(match[1])&&!receipted.has(name)
 })
}
export function costs(calls){
 const valid=calls.filter(x=>Number.isFinite(x.apiEquivalentUSD)&&x.apiEquivalentUSD>=0)
 const knownAI=valid.reduce((sum,x)=>sum+x.apiEquivalentUSD,0)
 const unpriced=calls.length-valid.length
 return {ai:unpriced?null:knownAI,knownAI,unpriced}
}
export function readMeter(root,history,meterBytes){
 let data=Buffer.alloc(0)
 try{data=readFileSync(join(root,'meter.ndjson'))}
 catch(e){if(e.code!=='ENOENT')throw e}
 // The append-only file can receive more receipts before a reader opens the published report.
 if(meterBytes===undefined)meterBytes=data.length
 if(!Number.isSafeInteger(meterBytes)||meterBytes<0||meterBytes>data.length||
  (meterBytes>0&&meterBytes<data.length&&data[meterBytes-1]!==10))throw Error('Invalid meter snapshot boundary')
 const calls=data.subarray(0,meterBytes).toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
 const {ai,knownAI,unpriced}=costs(calls)
 const missingMeter=missingReceipts(root,history,calls)
 return {calls,meterBytes,summary:{calls:calls.length,knownAI,unpriced,missingMeter,ai:missingMeter?null:ai}}
}
function usable(s,now,missing){
 return !missing&&Number.isFinite(s.marked)&&s.marked<=now&&now-s.marked<=120000&&Number.isFinite(s.book.nav)
}
export function changes(s,samples,now,missing){
 function compare(days){
  if(!usable(s,now,missing))return null
  const cutoff=s.marked-days*day
  const sample=samples.findLast(v=>v.at<=cutoff&&cutoff-v.at<=2*step&&Number.isFinite(v.nav))
  return sample?s.book.nav-sample.nav:null
 }
 return {period1:compare(1),period7:compare(7)}
}
export function observe(out,kind,s,now,missing){
 const key='marks-'+kind+'.json'
 const prior=out.has(key)?out.get(key):null
 const samples=prior?.seed===s.opening.seed&&prior?.opening===s.opening.at?prior.samples:[]
 if(usable(s,now,missing)&&(!samples.length||s.marked-samples.at(-1).at>=step)){
  samples.push({at:s.marked,nav:s.book.nav})
  out.put(key,{seed:s.opening.seed,opening:s.opening.at,samples:samples.filter(v=>v.at>=now-8*day)})
 }
 return changes(s,samples,now,missing)
}
