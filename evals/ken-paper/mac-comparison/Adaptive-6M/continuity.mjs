// Read-only market observations. They never settle a missed day or authorize a trade.
import {sessionAt,priorSession} from '../Paper-6M-runtime-806269f174/evals/ken-paper/equities.mjs'
import {usEnd} from '../Briefing-6M/news.mjs'
import {validPlan} from './policy.mjs'
const utc=ms=>new Date(ms).toISOString().slice(0,10)
export function requiredDay(kind,now){
 if(kind==='crypto')return utc(now-(16*60+35)*60000)
 const s=sessionAt(now)
 return s.open||s.ended?s.day:priorSession(s.day)
}
// The next daily review cannot run past a missing settlement. A rollover
// must not hide the failed attempt or its original usage receipts.
export function outstandingDay(kind,first,last,required){
 if(!last)return first
 if(last>=required)return
 const limit=Date.parse(required+'T22:00:00Z')
 for(let t=Date.parse(last+'T22:00:00Z')+86400000;t<=limit;t+=86400000){
  if(kind==='crypto'||sessionAt(t).active)return utc(t)
 }
}
// Both reports require a real close for the matching exchange session.
// A pair of opening balances can agree even when neither book settled.
export function settledDay(row,kind,required,now){
 if(!row||row.day!==required||!Number.isFinite(row.at)||row.at>now)return false
 if(kind==='crypto')return utc(row.at)===required
 if(!Number.isFinite(row.closed)||row.closed<row.at||row.closed>now)return false
 const close=sessionAt(row.closed)
 return close.ended&&close.day===required&&sessionAt(row.at).day===required
}
// A refused proposal is not a decision. Keep actual fills from mixed outcomes.
export function controlExecution(account){
 const denied=t=>!!(t?.blocked||t?.refused)
 const trades=account?.trades
 const blocked=!!(account?.attempts?.some(denied)||trades?.some(denied))
 const noFill=t=>denied(t)&&(t.qty==null||t.qty===0)
 const refusedOnly=blocked&&(account.attempts??[]).every(noFill)&&(trades??[]).every(noFill)
 return {blocked,refusedOnly,fills:trades?.filter(t=>!denied(t)&&Number.isFinite(t?.qty)&&t.qty>0&&Number.isFinite(t.price)&&t.price>0)}
}
export const completeAt=(r,now)=>Number.isFinite(r.at)&&Number.isFinite(r.completed)&&r.at<=r.completed&&r.completed<=now
export const timedPlan=r=>r.plan?.at===undefined||Number.isFinite(r.plan.at)&&r.at<=r.plan.at&&r.plan.at<=r.completed
// A daily row starts at joint settlement. An event row starts at the claim.
export const dailyPlan=(plan,at)=>validPlan(plan)&&(plan.at===undefined||Number.isFinite(plan.at)&&plan.at<=at)
export const rejectedTarget=r=>r.status==='hold'&&!r.signal?.observationOnly&&r.plan?.action==='target'&&
 timedPlan(r)&&validPlan(r.plan)&&controlExecution(r).refusedOnly
export const controlDecided=r=>!r.signal?.observationOnly&&timedPlan(r)&&!r.blocked?.length&&!controlExecution(r).blocked&&
 (r.status==='hold'?r.plan==null||validPlan(r.plan):['filled','simulated'].includes(r.status)&&r.plan?.action==='target'&&validPlan(r.plan))
// The owner-risk listener uses the quote timestamp as the event ID and trigger.
export const ownEvidence=r=>r.signal?.ownRisk===true&&r.signal.risk===true&&!r.signal.observationOnly&&
 typeof r.signal.symbol==='string'&&/^[A-Z0-9]{1,12}(?:[.][A-Z])?$/.test(r.signal.symbol)&&
 Number.isFinite(r.signal.at)&&r.signal.at===r.controlAt&&r.controlAt<=r.at&&
 (r.id===undefined||r.id==='evt_'+r.controlAt||r.id==='evt_risk_'+r.controlAt)&&timedPlan(r)
const acceptedPlan=r=>!r.blocked?.length&&!controlExecution(r).blocked&&validPlan(r.plan)
export const decidedAt=(r,now)=>!r.signal?.observationOnly&&(!r.signal?.ownRisk||ownEvidence(r))&&completeAt(r,now)&&timedPlan(r)&&
 ['hold','simulated'].includes(r.status)&&acceptedPlan(r)&&(r.status!=='simulated'||r.plan.action==='target')
export const dailyDecidedAt=(r,now)=>r.status===undefined&&!r.signal&&r.review===true&&
 Number.isFinite(r.at)&&r.at<=now&&(r.controlAt===undefined||Number.isFinite(r.controlAt)&&r.controlAt<=r.at)&&
 dailyPlan(r.plan,r.controlAt??r.at)&&!r.blocked?.length&&!controlExecution(r).blocked
export function newsSlot(now){
 if(!Number.isFinite(now)||now>=usEnd)return null
 const d=new Date(now+7*3600000),h=d.getUTCHours(),m=d.getUTCMinutes()
 if(m<35||m>=40||!(h>=17||h<=5||[8,11,14].includes(h)))return null
 return Math.floor(now/3600000)*3600000+35*60000
}
export async function checkNews(store,now,refresh){
 const slot=newsSlot(now)
 const key='news-slot.json'
 if(!slot||(store.has(key)&&store.get(key).slot>=slot))return
 store.put(key,{slot,started:now,status:'checking'})
 try{
  const r=await refresh()
  store.put(key,{slot,at:r.at,status:r.partial?'partial':'checked',received:r.received,newCount:r.newCount,deep:r.deep})
 }catch(e){
  store.put(key,{slot,at:Date.now(),status:'unavailable'})
  throw e
 }
}
export function observe(c,pulse,now){
 const row=pulse?.rows?.find(x=>x.market===c.kind)
 if(quoteHealth(c,pulse,now,true).status==='stale')return false
 const slot=Math.floor(now/300000),key='observations-'+utc(now)+'.json'
 if(c.lastObservation>=slot)return false
 const {store}=c
 const log=store.has(key)?store.get(key):{market:c.kind,scope:'Price samples only. Not fills, account marks or settled daily decisions.',samples:[]}
 const last=log.samples.at(-1)
 if(last?.slot>=slot){c.lastObservation=last.slot;return false}
 const watch=[...c.seed.companies['strong-both'].watch,c.kind==='us'?'SPY':'BTC']
 const prices={}
 for(const k of watch){
  const q=row.indicators?.[k]
  if(Number.isFinite(q?.at)&&q.at<=now&&now-q.at<60000&&Number.isFinite(q.price)&&q.price>0)prices[k]={at:q.at,price:q.price}
 }
 if(!Object.keys(prices).length||Object.keys(prices).length>row.current)return false
 const sample={slot,at:now,prices,missing:watch.filter(k=>!(k in prices))}
 log.samples.push(sample)
 store.put(key,log)
 c.lastObservation=slot
 return true
}
// A running process alone cannot attest to market coverage.
export function quoteHealth(ctx,pulse,now,expectedOpen){
 const wanted=[...ctx.seed.companies['strong-both'].watch,ctx.kind==='us'?'SPY':'BTC']
 const total=wanted.length
 if(!expectedOpen)return {status:'closed',current:0,total}
 const row=pulse?.rows?.find(v=>v.market===ctx.kind)
 const stale={status:'stale',current:0,total}
 if(!row?.active||!Number.isFinite(pulse.at)||pulse.at>now||now-pulse.at>=60000||
    !Number.isInteger(row.current)||row.current<=0||row.current>total)return stale
 const seen=wanted.filter(k=>{
  const q=row.indicators?.[k]
  return Number.isFinite(q?.at)&&q.at<=now&&now-q.at<60000&&Number.isFinite(q.price)&&q.price>0
 })
 const current=Math.min(row.current,seen.length)
 if(!current)return stale
 return {status:current===total?'current':'partial',current,total,latest:Math.max(...seen.map(k=>row.indicators[k].at))}
}
