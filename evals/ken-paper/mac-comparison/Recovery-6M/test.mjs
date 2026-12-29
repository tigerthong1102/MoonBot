import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {start,key,fund,check,gaps,revalue,apply,root} from './fund.mjs'
import {next,applySession,markNow} from './monitor.mjs'
import {acceptPlan,recorded,recentPlans} from './journal.mjs'
import {claim,afterDecision,run} from './decision.mjs'
import {snapshot} from './status.mjs'
function fixture(kind){
 const c=fund(kind),o=c.store.get('handover.json')
 const q=Object.fromEntries(Object.entries(o.lots).map(([k,v])=>[k,{bid:v.bid,at:v.quoteAt}]))
 const s=start(c,Object.fromEntries(Object.entries(o.lots).map(([k,v])=>[k,v.units])),q,o.at)
 c.store=storage(mkdtempSync(join(tmpdir(),'ken-recovery-')))
 c.store.put('handover.json',s.opening)
 c.store.put(key,s)
 return {s,c,q}
}
for(const k of ['crypto','us'])test(k+' has a fully invested inherited book, independent cost and hold',()=>{
 const {c,s}=fixture(k)
 check(c,s)
 assert.equal(s.book.cash,0)
 assert.equal(s.book.nav.toFixed(2),'50000.00')
 assert.equal((s.book.nav/s.opening.originalUSD).toFixed(3),'0.900')
 assert.equal(s.book.drawdown,0)
 assert(gaps(c,s).includes('cash'))
 const name=Object.keys(s.book.positions)[0]
 s.book.positions[name]*=2
 assert.notEqual(s.book.positions[name],s.hold.positions[name])
 assert.throws(()=>check(c,s))
})
test('No backdating. Crypto rebalance reconstructs cash, basis, hold and impact using the actual archived quotes',()=>{
 const real=fund('crypto'),rows=real.store.get(key).history
 const row=rows.find(x=>x.status==='simulated')
 assert.equal(rows[0].status,'blocked')
 assert(!rows[0].trades?.length)
 const q=real.store.get(row.id+'_quotes.json')
 const {market,owner}=real.store.get(row.id+'_input.json')
 const {c,s}=fixture('crypto')
 assert(Object.values(q).every(x=>x.at>row.plan.at))
 const r=apply(c,s,market,row.plan,q,row.completed,owner,market)
 assert.equal(r.trades.length,4)
 assert(r.trades.every(t=>t.side==='sell'&&t.reason&&Number.isFinite(t.realized)))
 assert.equal(s.book.nav,row.nav)
 assert.equal(s.book.cash,row.cash)
 assert.equal(s.hold.nav,row.passive)
 assert.equal(gaps(c,s).length,0)
 assert(Math.abs(s.hold.nav-s.book.nav-s.book.fees-s.book.friction)<1e-6)
 check(c,s)
})
test('Stale depth, changed owner and increases into inherited exposure cannot be booked',()=>{
 const real=fund('crypto'),row=real.store.get(key).history.find(x=>x.status==='simulated')
 const q=real.store.get(row.id+'_quotes.json')
 const {market,owner}=real.store.get(row.id+'_input.json')
 const {c,s}=fixture('crypto'),initial=structuredClone(s)
 const bad=structuredClone(q)
 bad.ETH.at=row.plan.at-1
 assert.throws(()=>apply(c,s,market,row.plan,bad,row.completed,owner,market))
 assert.throws(()=>apply(c,s,market,row.plan,q,row.completed,{...owner,paused:true},market))
 assert.throws(()=>apply(c,s,market,row.plan,q,row.completed,{...owner,version:91},market))
 assert.deepEqual(s,initial)
 const extra={...row.plan,weights:{LINK:5},grounds:{...row.plan.grounds,LINK:'test'}}
 const result=apply(c,s,market,extra,{...q,LINK:q.ETH},row.completed,owner,market)
 assert(result.blocked.length>0)
 assert.deepEqual(s,initial)
})
test('Earlier quotes wait for a strictly post-decision timestamp or expire',async()=>{
 const {c}=fixture('crypto'),t=Date.now()-1000
 let i=0
 const v=await afterDecision(c,['ETH'],t,async()=>({ETH:{at:t+(i++?1:-1)}}),async()=>{})
 assert.equal(i,2);assert.equal(v.ETH.at,t+1)
 await assert.rejects(afterDecision(c,['ETH'],t,async()=>({ETH:{at:t-1}}),async()=>{}))
})
test('Small price moves do not free a breach, deeper drawdown stops permanently',()=>{
 const {c,s,q}=fixture('crypto')
 const adjust=f=>Object.fromEntries(Object.entries(q).map(([k,x])=>[k,{bid:x.bid*f}]))
 revalue(c,s,adjust(.91),Date.now(),'test')
 assert(s.book.frozen&&!s.book.stopped)
 revalue(c,s,adjust(.93),Date.now(),'test')
 assert(s.book.frozen)
 revalue(c,s,adjust(.86),Date.now(),'test')
 assert(s.book.stopped)
 revalue(c,s,q,Date.now(),'test')
 assert(s.book.stopped)
 check(c,s)
})
test('Matching day one corporate event is paid to inherited shares in both books, never twice',()=>{
 const {c,s}=fixture('us'),day='2026-12-21'
 const input={feed:'iex',day,marketOpen:true,adjustment:'all',actions:{from:day,through:day,complete:true,events:[{id:'event-1234',ticker:'JPM',ex:day,detail:{kind:'dividend',usd:1,pay:day}}]}}
 applySession(c,s,day,input)
 assert.equal(s.book.cash,37)
 assert.equal(s.hold.cash,37)
 assert.equal(s.income,37)
 assert.throws(()=>applySession(c,s,day,input))
})
test('Corporate actions fail closed when prior close or verification missing',()=>{
 const {s,c}=fixture('us')
 const day='2026-12-21'
 assert.throws(()=>applySession(c,s,day,{day,feed:'iex',marketOpen:true,adjustment:'all',actions:{from:day,through:day,complete:false,events:[]}}))
 assert.equal(s.day,null)
})
test('Signals expire, preview does not trade, concurrent or repeated claims fail',()=>{
 const {s,c}=fixture('crypto'),now=Date.now()
 const p={at:now,rows:[{market:c.kind,active:true}]}
 const e={at:now,version:c.owner().version,signal:{at:now,symbol:'ETH'}}
 assert(!next(c,s,now+95000,p,e))
 const row=next(c,s,now,p,e)
 assert.equal(row.id,'evt_'+now)
 claim(c,s,row)
 assert.throws(()=>claim(c,s,row))
 assert(!next(c,s,now,p,e))
 assert(!next(fund('us'),fixture('us').s,Date.parse('2026-12-20T22:00:00Z'),p,e))
})
test('No new cash or price mark with a missing observation',async()=>{
 const {s,c}=fixture('crypto')
 await assert.rejects(markNow(c,async()=>({})))
 assert.deepEqual(c.store.get(key),s)
})
test('An unreadable owner file cannot strand a claim or consume its signal',async()=>{
 const {s,c}=fixture('crypto'),at=s.opening.at+1000
 const row={id:'owner_read',type:'event',at,signal:{at,symbol:'ETH'}}
 c.owner=()=>{throw Error('Owner read failed')}
 await assert.rejects(run(c,row),/Owner read failed/)
 assert.deepEqual(c.store.get(key),s)
 c.owner=()=>({paused:true})
 await run(c,row)
 const after=c.store.get(key)
 assert.equal(after.pending,undefined)
 assert.equal(after.history[0].status,'paused')
})
test('Meters reflect confirmed strong models and all seats',()=>{
 for(const k of ['us','crypto']){
  const c=fund(k),m=readFileSync(join(c.store.root,'meter.ndjson'),'utf8').trim().split('\n').map(JSON.parse).filter(x=>x.day==='intake')
  assert.equal(m.length,5+c.org.desks.length)
  assert(m.every(x=>x.ok&&x.effort==='high'&&x.usage.model==='gpt-6.3-astra'))
  const report=snapshot(c,Date.now())
  const all=readFileSync(join(c.store.root,'meter.ndjson'),'utf8').trim().split('\n').map(JSON.parse)
  const missing=all.filter(x=>!Number.isFinite(x.apiEquivalentUSD)).length
  assert(report.knownAI>0)
  assert.equal(report.knownAI,all.reduce((total,x)=>total+(x.apiEquivalentUSD??0),0))
  assert.equal(report.unpriced,missing)
  assert.equal(report.ai,missing?null:report.knownAI)
 }
})
test('No brokerage submission or credential reader in the worker',()=>{
 for(const file of ['listener','monitor','status','open','decision','fund']){
  const src=readFileSync(join(root,file+'.mjs'),'utf8')
  assert(!/place_\w+_order|broker\.mjs|connect\(true|process\.env|\/orders|cancel_order|Paper-6M-runtime-[^/]+\/monitor\/paper/.test(src))
 }
})
test('A new eligible symbol after remediation gets its own bid, basis and exit cost',()=>{
 const c=fund('crypto'),row=c.store.get(key).history.find(x=>x.status==='simulated')
 const {s}=fixture('crypto'),q=c.store.get(row.id+'_quotes.json')
 const {market,owner}=c.store.get(row.id+'_input.json')
 apply(c,s,market,row.plan,q,row.completed,owner,market)
 const raw=structuredClone(market)
 raw.facts.LINK={...raw.facts.ETH,eligible:true}
 q.LINK=structuredClone(q.ETH)
 const plan={action:'target',at:row.plan.at,weights:{ETH:14,XRP:14,LINK:5},grounds:{ETH:'test',XRP:'test',LINK:'fixture'}}
 const result=apply(c,s,raw,plan,q,row.completed,owner,raw)
 assert(s.book.positions.LINK>0&&s.basisBySymbol.LINK>0&&s.prices.LINK===q.LINK.bid)
 assert(result.trades.some(t=>t.symbol==='LINK'&&t.side==='buy'))
 check(c,s)
})

for(const failure of ['quotes','balances'])test('A failed '+failure+' write cannot commit or report proposed sales',async t=>{
 const real=fund('crypto')
 const sample=real.store.get(key).history.find(h=>h.status==='simulated')
 const q=real.store.get(sample.id+'_quotes.json')
 const {market,owner}=real.store.get(sample.id+'_input.json')
 const {c,s}=fixture('crypto')
 c.owner=()=>owner
 const row={id:'qa',at:market.at,type:'daily'}
 t.mock.method(Date,'now',()=>sample.completed)
 const put=c.store.put.bind(c.store)
 let failed=false
 c.store.put=(name,value)=>{
  if(!failed&&(failure==='quotes'?name==='qa_quotes.json':name===key&&value.history.at(-1)?.status==='simulated')){
   failed=true
   throw Object.assign(Error('Failed write'),{code:'EIO'})
  }
  put(name,value)
 }
 await assert.rejects(run(c,row,async()=>market,{decide:async()=>sample.plan,prices:async()=>q}),{code:'EIO'})
 assert.ok(failed)
 const after=c.store.get(key)
 assert.deepEqual(after.book.positions,s.book.positions)
 assert.equal(after.book.cash,s.book.cash)
 assert.equal(after.marked,sample.completed)
 assert.equal(after.prices.ETH,q.ETH.bid)
 assert.equal(after.priceTimes.ETH,q.ETH.at)
 assert.equal(after.history.length,1)
 assert.equal(after.history[0].status,'blocked')
 assert(!after.history[0].trades?.length)
 assert.equal(after.pending,undefined)
 assert.equal(snapshot(c,Date.now()).fills,0)
 // A historical failed write must not become an execution or the next prompt's prior decision.
 after.history[0].trades=sample.trades
 put(key,after)
 const view=snapshot(c,Date.now())
 assert(view.inconsistent&&view.missingMeter)
 assert.equal(view.ai,null)
 assert.equal(view.afterAI,null)
 assert.equal(view.lastFill,undefined)
 assert.equal(view.fills,0)
 assert.deepEqual(recentPlans(after),[])
 // An older receipt or a paid desk cannot account for the missing CEO receipt.
 c.store.put('strong-both_qa_ceo.json',sample.plan)
 const receipt={id:'strong-both',day:'qa',stage:'ceo',ok:true,apiEquivalentUSD:.05,start:sample.completed-1,ms:1}
 c.store.append({...receipt,day:'prior'})
 c.store.append({...receipt,stage:'desk0'})
 const partial=snapshot(c,Date.now())
 assert.equal(partial.knownAI,.1)
 assert.equal(partial.ai,null)
 assert.equal(partial.afterAI,null)
 c.store.append(receipt)
 const complete=snapshot(c,Date.now())
 assert.equal(complete.missingMeter,false)
 assert(Math.abs(complete.ai-.15)<1e-8)
 c.store.append({...receipt,start:undefined})
 const ambiguous=snapshot(c,Date.now())
 assert.equal(ambiguous.missingMeter,true)
 assert.equal(ambiguous.ai,null)
 assert(Math.abs(ambiguous.knownAI-.15)<1e-8)
})
test('Contradictory holds and preview targets are never committed decisions',()=>{
 const hold={action:'hold',weights:{},grounds:{},reason:'Wait'}
 for(const patch of [{weights:{ETH:10}},{grounds:{ETH:'Sell'}}]){
  const plan={...hold,...patch}
  const row={}
  assert.throws(()=>acceptPlan(row,plan))
  assert.deepEqual(row,{})
  assert.equal(recorded({status:'hold',plan}).status,'blocked')
 }
 assert.throws(()=>acceptPlan({},{...hold,action:'target'},true))
 assert.equal(recorded({status:'hold',plan:hold}).status,'hold')
})
