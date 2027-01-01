import assert from 'node:assert/strict'
import {key,keys,check,lock,revalue,brief,saveReviewMark} from './fund.mjs'
import {acceptPlan} from './journal.mjs'
import {claim,finish,settle,afterDecision} from './decision.mjs'
import {hash} from '../Adaptive-6M/policy.mjs'
import {utc} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {mixedMarket,valuation,propose,rebalance} from './multi.mjs'
export async function reviewMixed(c,row,fetch,provider={propose,prices:afterDecision}){
 let s=c.store.get(key)
 check(c,s)
 const open=c.open(row.at),owner=c.owner()
 assert(open.length)
 if(row.type==='event'){
  row.previousSignal=s.lastSignal
  s.lastSignal=s.signals[row.venue]
  s.signals[row.venue]=row.signal.at
 }
 claim(c,s,row)
 try{
  if(s.book.stopped||owner.paused){row.status='paused';row.reason='Paused by the owner or the capital policy.';return}
  const raw=await fetch(open)
  const now=Date.now()
  s=c.store.get(key)
  assert.equal(s.pending?.id,row.id)
  assert.deepEqual(c.open(now),open)
  const prices={}
  for(const v of open){
   const m=raw[v]
   assert(!lock(c.parts[v])&&m.day===utc(now)&&m.at<=now&&now-m.at<120000)
   if(v==='us')assert(s.day===m.day)
   for(const k of [...keys(s).filter(k=>c.select(k)===v),m.benchmark]){
    const f=m.facts[k]
    assert(f?.bid>0&&f.ask>=f.bid&&f.at<=now&&now-f.at<120000)
    prices[k]=f
   }
  }
  if(open.every(v=>raw[v].at>=s.marked))revalue(c,s,valuation(c,s,prices,open),now,open.join('+')+' bid')
  saveReviewMark(c,s)
  const market=mixedMarket(c,s,raw,owner,open)
  const anchor=hash([s.book.positions,s.book.cash,s.applied])
  row.evidenceAt=Math.min(...open.map(v=>raw[v].at))
  row.eligible=Object.keys(market[row.venue].facts).filter(k=>market[row.venue].facts[k].eligible)
  c.store.put(row.id+'_input.json',{market,state:brief(c,s),open,owner,signal:row.signal})
  const p=await provider.propose(c,s,row,market,owner,open)
  acceptPlan(row,p)
  assert.deepEqual(owner,c.owner())
  assert.deepEqual(c.open(Date.now()),open)
  assert(Date.now()-row.evidenceAt<600000)
  if(p.action==='hold'){row.status='hold';return}
  Object.entries(p.weights).forEach(([k,w])=>{assert(open.includes(c.select(k))&&w>=0)})
  const names=[...new Set([...keys(s),...Object.keys(p.weights)])]
  const q=Object.assign({},...await Promise.all(open.map(v=>{
   const ks=names.filter(k=>c.select(k)===v)
   return ks.length?provider.prices(c.parts[v],ks,p.at):{}
  })))
  const current=c.store.get(key)
  assert(current.pending?.id===row.id&&hash([current.book.positions,current.book.cash,current.applied])===anchor)
  const result=rebalance(c,current,row,p,raw,market,q,Date.now(),owner,open)
  const next=result.s
  settle(c,next,row,result.trades,q)
 }catch(e){
  row.status='blocked'
  row.reason='No fill. Verify quotes, market hours, capital limits and data.'
  row.error=e.code??e.name
  throw e
 }finally{
  if(c.store.get(key).pending?.id===row.id)finish(c,row)
 }
}
