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
export function completedAt(r){
 if(!Number.isFinite(r.start))return
 if(r.ms==null)return r.start
 if(Number.isFinite(r.ms)&&r.ms>=0&&Number.isFinite(r.start+r.ms))return r.start+r.ms
}
// A meter belongs to one portfolio. The same seat in a different portfolio,
// or a failed attempt followed by a successful retry, is a separate call.
export function reconcileCalls(rows){
 const seen=new Map(),calls=[]
 for(const r of rows){
  if(r.id&&r.stage&&Number.isFinite(r.start)){
   const key=JSON.stringify([r.id,r.day,r.cacheKey,r.stage,r.start,r.ms,r.ok])
   const i=seen.get(key)
   if(i!==undefined){
    const prior=calls[i]
    calls[i]={...prior,duplicateReceipt:true}
    if(prior.apiEquivalentUSD!==r.apiEquivalentUSD)calls[i].apiEquivalentUSD=null
    if(prior.usage?.input!==r.usage?.input||prior.usage?.output!==r.usage?.output)calls[i].usage=null
    continue
   }
   seen.set(key,calls.length)
  }
  calls.push(r)
 }
 return calls
}
// A cached answer can predate the reporting window. Its receipt cannot
// finish after the journal entry that consumed it.
export function missingReceipts(root,history,calls,arm){
 if(!history.length)return false
 const receipted=new Map(),reviews=new Map()
 for(const r of calls){
  if(r.ok===false)continue
  const key=r.id+'_'+r.day,name=key+'_'+r.stage+'.json'
  const at=completedAt(r)
  if(at===undefined)continue
  if(r.stage==='ceo'||r.stage==='screen')reviews.set(key,Math.min(at,reviews.get(key)??Infinity))
  receipted.set(name,Math.min(at,receipted.get(name)??Infinity))
 }
 const ids=new Map()
 for(const h of history){
  for(const id of arm?[arm]:h.intents?Object.keys(h.intents):['strong-both']){
   const key=id+'_'+(h.id??h.day)
   const deadline=h.completed??h.at??Infinity
   ids.set(key,Math.min(deadline,ids.get(key)??Infinity))
   const plan=h.intents?.[id]??h.plan
   if(plan&&plan.source!=='eligibility'&&h.review!==false&&(!reviews.has(key)||reviews.get(key)>deadline))return true
  }
 }
 return readdirSync(root).some(name=>{
  const match=/^(.+)_(?:desk\d+|board\d+|challenge\d+|ceo|screen|researchLead)\.json$/.exec(name)
  return match&&ids.has(match[1])&&(!receipted.has(name)||receipted.get(name)>ids.get(match[1]))
 })
}
export function costs(calls){
 const valid=calls.filter(x=>Number.isFinite(x.apiEquivalentUSD)&&x.apiEquivalentUSD>=0)
 const knownAI=valid.reduce((sum,x)=>sum+x.apiEquivalentUSD,0)
 const unpriced=calls.length-valid.length
 return {ai:unpriced?null:knownAI,knownAI,unpriced}
}
export function readMeter(root,history,meterBytes,asOf=Infinity){
 let data=Buffer.alloc(0)
 try{data=readFileSync(join(root,'meter.ndjson'))}
 catch(e){if(e.code!=='ENOENT')throw e}
 // The append-only file can receive more receipts before a reader opens the published report.
 if(meterBytes===undefined)meterBytes=data.length
 if(!Number.isSafeInteger(meterBytes)||meterBytes<0||meterBytes>data.length||
  (meterBytes>0&&meterBytes<data.length&&data[meterBytes-1]!==10))throw Error('Invalid meter snapshot boundary')
 const rows=data.subarray(0,meterBytes).toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
 const undated=rows.some(r=>completedAt(r)===undefined)
 const calls=reconcileCalls(rows.filter(r=>completedAt(r)<=asOf||!Number.isFinite(asOf)&&r.start===undefined))
 const {ai,knownAI,unpriced}=costs(calls)
 const missingMeter=undated||calls.some(r=>r.duplicateReceipt)||missingReceipts(root,history,calls)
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
