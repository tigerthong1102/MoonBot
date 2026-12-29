import {readDepth} from './opportunity.mjs'
import assert from 'node:assert/strict'
import {existsSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {mandate,hash,reason,evaluate,transact,validPlan} from './policy.mjs'
import {summaryLast} from './daily.mjs'
import {inWindow,openDay,utc,valid} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {mark} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {quotesFor} from '../Paper-6M-runtime-806269f174/evals/ken-paper/equities.mjs'
import {research,depth} from '../Paper-6M-runtime-806269f174/evals/ken-paper/coinbase.mjs'
import {filings} from '../Paper-6M-runtime-806269f174/evals/ken-paper/filings.mjs'
import {connect} from '../Paper-6M-runtime-806269f174/monitor/alpaca.mjs'
const reviewLocked=ctx=>existsSync(join(ctx.src.root,'review.lock'))
const ledger='intraday.json'
export async function prices(ctx,keys,after=0){
 if(!keys.length)return {}
 assert(inWindow(ctx.seed,Date.now()))
 if(ctx.kind==='crypto')return depth(keys)
 const api=await connect(false)
 try{
  const clock=await api.read('get_clock')
  assert(clock.is_open===true&&Math.abs(Date.now()-Date.parse(clock.timestamp))<60000&&inWindow(ctx.seed,Date.parse(clock.timestamp)))
  const {quotes}=await api.read('get_stock_latest_quote',{symbols:keys.join(','),feed:'iex',currency:'USD'})
  return quotesFor(keys,quotes,Date.now(),after)
 }finally{api.close()}
}
export function advance(ctx,now){
 if(ctx.kind!=='us'||!inWindow(ctx.seed,now))return
 const s=ctx.store.get(ledger),day=utc(now)
 if(s.day===day||!ctx.src.has(day+'_input.json')||!ctx.src.has(day+'_research.json'))return
 openDay(s,day,ctx.src.get(day+'_input.json'),ctx.seed)
 ctx.store.put(ledger,s)
}
export function pollMarket(c,now,{daily,feed,once,warn,quote=prices}){
 try{
  if(c.store.get('start.json').seed!==hash(c.src.get('seed.json')))throw Error('Mandate changed')
  advance(c,now)
 }catch(e){warn(c,'daily',e);return}
 let allowDecision=true
 try{daily(c,now)}catch(e){allowDecision=false;warn(c,'daily',e)}
 try{
  const stamp=Date.now()
  if(c.mark||!inWindow(c.seed,stamp))return
  const latest=feed.get('pulse.json'),p=latest.rows.find(x=>x.market===c.kind)
  if(!p?.active||!Number.isFinite(latest.at)||latest.at>stamp||stamp-latest.at>90000)return
  const s=c.store.get(ledger)
  if(Object.keys(s.book.positions).length&&stamp-s.marked>=30000&&(!c.lastMark||stamp-c.lastMark>=15000)){
   c.lastMark=stamp
   once(c,'mark',async()=>{await markHeld(c,Date.now(),quote);c.dirty=true})
   return
  }
  if(!allowDecision||c.event)return
  const mtime=statSync(join(c.live.root,'ledger.json')).mtimeMs
  if(!c.control||mtime!==c.mtime){
   c.control=c.live.get('ledger.json').history.at(-1)??{}
   c.mtime=mtime
  }
  const e=nextEvent(c,s,c.control,stamp)
  if(e)once(c,'event',async()=>{await respond(c,e,p);c.dirty=true})
 }catch(e){warn(c,'intraday',e)}
}
// Retry only transient read timeouts, before any inference, claim settlement or execution.
export async function freshResearch(org,signal,read=research,clock=Date.now){
 const start=clock()
 try{return await read(org)}
 catch(e){
  const now=clock()
  if(e.name!=='TimeoutError'||now-start>30000||!signal||!Number.isFinite(signal.at)||signal.at>now||now-signal.at>=45000)throw e
  const result=await read(org)
  assert(clock()-signal.at<90000,'Expired during refresh')
  return result
 }
}
export async function packet(ctx,signal){
 const now=Date.now(),day=utc(now)
 if(ctx.kind==='crypto'){
  const raw=await freshResearch(mandate(ctx.seed),signal)
  const s=ctx.store.get(ledger)
  const candidate=evaluate(ctx,raw,s.book,ctx.owner(),s.applied)
  const names=Object.keys(candidate.facts).filter(k=>candidate.facts[k].eligible||s.book.positions[k])
  if(names.length){
   try{
    const quotes=await depth(names),now=Date.now()
    for(const k of names){
     const observed=readDepth(quotes[k],now)
     if(observed&&observed.at>=raw.facts[k].at){
      Object.assign(raw.facts[k],{at:observed.at,ask:observed.ask,bid:observed.bid,visibleDepth:observed})
     }
    }
    raw.at=now
   }catch{raw.depthStatus='Unavailable. Do not assume the book can fill a target.'}
  }
  return raw
 }
 const m=ctx.src.get(day+'_research.json')
 assert(m.day===day&&now-m.at<7*3600000&&now>=m.at)
 if(!m.filings)m.filings=await filings(Object.keys(m.facts),day)
 const book=await prices(ctx,Object.keys(m.facts))
 for(const [k,f] of Object.entries(m.facts)){
  const {at,bid,ask}=book[k]
  Object.assign(f,{at,bid,ask,visibleDepth:readDepth(book[k],Date.now())})
 }
 m.originalAt=m.at
 m.at=Date.now()
 return m
}
// The control observer and the independent freeze detector have independent
// cursors. Older ledgers may already have claimed a freeze using an evt_ ID.
const riskCursor=s=>s.lastRisk??s.history.findLast(h=>h.signal?.ownRisk)?.controlAt??-Infinity
export function nextEvent(ctx,s,control,now){
 if(s.risk?.ownRisk&&s.risk.at>riskCursor(s)&&s.risk.at<=now){
  return {at:s.risk.at,signal:s.risk,version:ctx.owner().version}
 }
 if(control?.signal&&!control.signal.ownRisk&&control.at>s.lastSignal&&control.at<=now)return control
}
export function claim(ctx,s,event,now){
 const {signal}=event
 if(event.at<=(signal.ownRisk?riskCursor(s):s.lastSignal))return
 assert(Number.isFinite(signal.at)&&event.at<=now&&signal.at<=now)
 assert([...mandate(ctx.seed).watch,ctx.kind==='crypto'?'BTC':'SPY'].includes(signal.symbol))
 const item={id:(signal.ownRisk?'evt_risk_':'evt_')+event.at,at:now,controlAt:event.at,day:utc(now),signal,status:'checking'}
 if(!signal.ownRisk)item.controlVersion=event.version
 const fresh=inWindow(ctx.seed,now)&&utc(event.at)===utc(now)&&now-signal.at<90000
 if(!fresh||signal.observationOnly||reviewLocked(ctx)||s.book.stopped||(ctx.kind==='us'&&s.day!==utc(now))){
  item.status='skipped'
  item.reason='Closed session, stale signal, risk stop or pending research. No replay.'
  if(fresh&&signal.observationOnly===true){
   item.reason='Observation only. No decision requested.'
   try{item.version=ctx.owner().version}
   catch{item.reason='Observation only. Owner policy unavailable.'}
  }
 }
 if(signal.ownRisk)s.lastRisk=event.at
 else s.lastSignal=event.at
 s.history.push(item)
 return item
}
export async function respond(ctx,event,pulse,feeds={packet,prices,reason}){
 const {seed,store,kind}=ctx,org=mandate(seed),t=Date.now()
 const s=store.get(ledger)
 const row=claim(ctx,s,event,t)
 if(!row)return
 store.put(ledger,s)
 if(row.status!=='checking')return
 const anchor=hash(s.book.positions)
 try{
  const owner=ctx.owner()
  row.version=owner.version
  assert(Number.isInteger(row.version)&&owner.version===event.version,'Owner policy changed')
  const raw=await feeds.packet(ctx,row.signal)
  assert(raw.day===row.day&&Date.now()-raw.at<90000&&raw.at<=Date.now()&&inWindow(seed,Date.now()))
  const base=store.get(ledger)
  for(const k of [...Object.keys(base.book.positions),row.signal.symbol,raw.benchmark])assert(valid(raw.facts[k],Date.now()))
  if(raw.at>=base.marked){
   mark(base.book,raw.facts,org)
   base.marked=raw.at
   store.put(ledger,base)
  }
  assert(!base.book.stopped,'Hard stop')
  const market=evaluate(ctx,raw,base.book,owner,base.applied)
  const indicators=Object.fromEntries(Object.entries(pulse?.indicators??{}).filter(([,v])=>v.at<=t&&t-v.at<=60000))
  const evidence={...row.signal,indicators,units:'Moves 1, 5, 30 minutes in %. Trigger only. Intraday simulation. No broker.'}
  row.evidenceAt=market.at
  row.eligible=Object.keys(market.facts).filter(k=>market.facts[k].eligible)
  row.blocks=market.blocks
  store.put(row.id+'_input.json',{market,signal:evidence})
  const plan=await feeds.reason(ctx,row.id,market,base.book,owner,summaryLast(s.history.slice(0,-1),t),evidence)
  assert(validPlan(plan),'Conflicting plan and action')
  Object.assign(row,{plan,reason:plan.reason,invalidation:plan.invalidation,evidenceAt:market.at,eligible:Object.keys(market.facts).filter(k=>market.facts[k].eligible),blocks:market.blocks})
  assert(!reviewLocked(ctx)&&inWindow(seed,Date.now())&&utc(Date.now())===row.day,'Review in progress or window closed')
  assert.deepEqual(ctx.owner(),owner)
  if(plan.action==='hold'){row.status='hold';return}
  const keys=[...new Set([...Object.keys(plan.weights),...Object.keys(base.book.positions)])]
  assert(keys.every(k=>org.watch.includes(k)))
  const q=await feeds.prices(ctx,keys,plan.at)
  const active=store.get(ledger)
  assert((event.signal.ownRisk?active.lastRisk:active.lastSignal)===event.at&&hash(active.book.positions)===anchor&&!reviewLocked(ctx))
  assert(!active.book.stopped)
  const current=evaluate(ctx,raw,active.book,owner,active.applied)
  for(const k of keys){
   assert(!current.facts[k].eligible||market.facts[k].eligible,'No new approval on an existing plan')
   if(kind==='us')assert.equal(current.facts[k].priceCeiling,market.facts[k].priceCeiling)
  }
  const result=transact(ctx,active.book,current,plan,q,Date.now(),owner,'event')
  row.quotes=q
  row.trades=result.trades
  row.blocked=result.blocked
  row.status=row.blocked.length?'blocked':row.trades.length?'simulated':'hold'
  row.filledBook=result.book
 }catch(e){
  row.status='blocked'
  row.reason='No execution. Check the evidence, capital rules and timing.'
  row.error=e.name==='TimeoutError'?'quote-timeout':/usage limit/i.test(e.message)?'usage-limit':/timed out|timeout/i.test(e.message)?'timeout':e.code??e.name
  throw e
 }finally{
  const current=store.get(ledger)
  assert.equal(current.history.at(-1).id,row.id)
  const pending=current.history.at(-1)
  if(pending.panelRequested)Object.assign(row,{panelRequested:true,panelRequestedAt:pending.panelRequestedAt})
  if(row.filledBook){
   current.book=row.filledBook
   current.marked=Date.now()
   delete row.filledBook
  }
  Object.assign(row,{nav:current.book.nav,cash:current.book.cash,completed:Date.now()})
  current.history[current.history.length-1]=row
  store.put(ledger,current)
 }
}
// No separate price stream. Revalue an open shadow position from a fresh executable bid.
export async function markHeld(ctx,now,quote=prices){
 const {store,seed}=ctx
 if(!inWindow(seed,now))return
 const state=store.get(ledger)
 const keys=Object.keys(state.book.positions)
 if(!keys.length||now-state.marked<30000||ctx.kind==='us'&&state.day!==utc(now))return
 const q=await quote(ctx,keys)
 const s=store.get(ledger)
 if(!inWindow(seed,Date.now())||s.marked!==state.marked||hash(state.book)!==hash(s.book))return
 assert(keys.every(k=>valid(q[k],Date.now())&&q[k].at>=s.marked))
 const was=s.book.frozen
 mark(s.book,q,mandate(seed))
 s.marked=Math.max(...keys.map(k=>q[k].at))
 if(!was&&s.book.frozen&&!s.book.stopped)s.risk={symbol:keys[0],at:s.marked,risk:true,ownRisk:true}
 store.put(ledger,s)
}
