import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {acceptPlan} from './journal.mjs'
import {hash} from '../Adaptive-6M/policy.mjs'
import {prices} from '../Adaptive-6M/events.mjs'
import {utc,inWindow} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {key,keys,lock,assess,apply,check,brief,decide,revalue,saveReviewMark} from './fund.mjs'
export function claim(c,s,row){
 assert(!s.pending&&!s.history.some(h=>h.id===row.id),'Already claimed')
 assert(row.at>=s.opening.at&&row.at<=Date.now())
 if(row.type==='event'){
  assert(row.signal.at>s.lastSignal&&row.signal.at<=row.at&&row.at-row.signal.at<90000)
  if(!row.signal.ownRisk)s.lastSignal=row.signal.at
 }
 s.pending=row
 c.store.put(key,s)
}
// Only the ledger containing the corresponding balances may contain fills.
// The pending row remains free of proposed trades if either write fails.
export function settle(c,next,row,trades,quotes,blocked=[]){
 assert.equal(next.pending?.id,row.id)
 assert(!blocked.length||!trades.length)
 const status=blocked.length?'blocked':trades.length?'simulated':'hold'
 const committed={...row,status,trades,blocked,nav:next.book.nav,cash:next.book.cash,passive:next.hold.nav,completed:Date.now()}
 delete next.pending
 next.history.push(committed)
 check(c,next)
 if(trades.length)c.store.put(row.id+'_quotes.json',quotes)
 c.store.put(key,next)
 Object.assign(row,{status,trades,blocked})
}
export function finish(c,row){
 const s=c.store.get(key)
 assert.equal(s.pending?.id,row.id)
 delete s.pending
 s.history.push({...row,nav:s.book.nav,cash:s.book.cash,passive:s.hold.nav,completed:Date.now()})
 check(c,s)
 c.store.put(key,s)
}
// Exchanges timestamp the book, not the download. Wait only for a NEW snapshot.
export async function afterDecision(c,names,after,quote=prices,wait=sleep){
 for(const delay of [4500,5000,9000,12000]){
  await wait(delay)
  assert(Date.now()-after<50000&&inWindow(c.seed,Date.now()))
  const q=await quote(c,names,0)
  if(names.every(k=>q[k]?.at>after&&q[k].at<=Date.now()))return q
 }
 throw Error('No new book after decision')
}
export async function run(c,row,fetch,provider={decide,prices:afterDecision}){
 let s=c.store.get(key)
 check(c,s)
 const preview=row.type==='preview',owner=c.owner()
 claim(c,s,row)
 try{
  assert(!lock(c))
  if(owner.paused||s.book.stopped){
   row.status='paused'
   row.reason=owner.paused?'Paused by the owner.':'Risk limit reached.'
   return
  }
  const raw=await fetch()
  const now=Date.now()
  s=c.store.get(key)
  assert.equal(s.pending.id,row.id)
  if(!preview){
   assert(raw.at<=now&&now-raw.at<120000&&raw.day===utc(now)&&inWindow(c.seed,now))
   if(c.kind==='us')assert.equal(s.day,raw.day)
   for(const k of [...keys(s),raw.benchmark,...(row.signal?[row.signal.symbol]:[])]){
    const f=raw.facts[k]
    assert(Number.isFinite(f.bid)&&f.bid>0&&f.ask>=f.bid&&f.at<=now&&now-f.at<120000)
   }
   if(raw.at>=s.marked)revalue(c,s,raw.facts,raw.at,'bid')
   saveReviewMark(c,s)
  }
  const market=assess(c,s,raw,owner,preview)
  if(preview){
   market.rule+=' CLOSED, prior session only. No execution. Assess inherited book, give reason for each holding and conditional priorities for opening in reason or execution. Return hold with empty weights and grounds. Do not treat missing live data alone as a sell thesis. No carryover orders.'
   market.priorSession=raw.priorSession
  }
  const anchor=hash([s.book.cash,s.book.positions,s.applied])
  row.evidenceAt=raw.at
  row.eligible=Object.keys(market.facts).filter(k=>market.facts[k].eligible)
  c.store.put(row.id+'_input.json',{market,owner,book:s.book,state:brief(c,s),signal:row.signal})
  const p=await provider.decide(c,s,row,market,owner)
  acceptPlan(row,p,preview)
  if(preview){row.status='preview';return}
  assert.deepEqual(c.owner(),owner)
  assert(!lock(c)&&inWindow(c.seed,Date.now())&&raw.day===utc(Date.now())&&Date.now()-raw.at<600000)
  if(p.action==='hold'){row.status='hold';return}
  const names=[...new Set([...keys(s),...Object.keys(p.weights)])]
  assert(names.every(k=>c.org.watch.includes(k)))
  const q=await provider.prices(c,names,p.at)
  const next=c.store.get(key)
  assert(next.pending?.id===row.id&&hash([next.book.cash,next.book.positions,next.applied])===anchor)
  assert(names.every(k=>q[k].at>=(next.priceTimes?.[k]??0)))
  const result=apply(c,next,raw,p,q,Date.now(),owner,market)
  settle(c,result.blocked.length?c.store.get(key):next,row,result.trades,q,result.blocked)
  return
 }catch(e){
  row.status='blocked';row.error=e.code??e.name;row.phase=e.stack?.split('\n').find(l=>l.includes('/Recovery-6M/'))?.split('/Recovery-6M/').pop()?.slice(0,80)
  row.reason='No fill. Check data freshness, limits and model output.'
  throw e
 }finally{
  if(c.store.get(key).pending?.id===row.id)finish(c,row)
 }
}
