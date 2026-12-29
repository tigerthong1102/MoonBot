import {test as checkCase} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {start,record,revalue,root,key,check,fund,assess,apply,keys,news} from './fund.mjs'
import {hybrid,rebalance,mixedMarket} from './multi.mjs'
import {tokens,reviewX} from './tokens.mjs'
import {reviewMixed} from './mixed-review.mjs'
import {run} from './decision.mjs'
import {recentPlans} from './journal.mjs'
import {xNext} from './extended.mjs'
import {recovering,lines} from './report.mjs'
import {readMeter} from './freshness.mjs'
import {assign} from './research.mjs'
import {snapshot,publish} from './status.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
const t=Date.parse('2026-12-21T14:38:00Z')
let us,cr,m,x
// The report arithmetic can run without the private handover records.
const test=(name,runCase)=>checkCase(name,ctx=>{
 if(!us)[us,cr,m,x]=[fund('us'),fund('crypto'),hybrid(),tokens()]
 return runCase(ctx)
})
function trial(c,s){
 const raw={us:us.src.get('preview-quality.json'),crypto:cr.store.get('review_after_stale_input.json').market}
 const q={}
 for(const v of ['us','crypto']){
  const a=raw[v]
  Object.assign(a,{venue:v==='us'?'Alpaca IEX USD':'Coinbase Exchange USD',at:t-30000,day:'2026-12-21'})
  for(const [k,f] of Object.entries(a.facts)){
   const bid=s.prices[k]??f.bid??100,ask=bid*1.0001
   Object.assign(f,{bid,ask,at:a.at,last:'2026-12-20'})
   q[k]={bid,ask,bids:[[bid,1e9]],asks:[[ask,1e9]],at:t-3000}
  }
 }
 return {q,raw}
}
function reviewFixture(source){
 const c={...source,store:storage(mkdtempSync(join(tmpdir(),'ken-review-')))}
 const opening=source.store.get('handover.json'),quantities={},facts={}
 for(const [k,lot] of Object.entries(opening.lots)){
  quantities[k]=lot.units
  facts[k]={bid:lot.bid,at:lot.quoteAt}
 }
 const s=start(c,quantities,facts,opening.at)
 s.day='2026-12-21'
 c.store.put('handover.json',s.opening)
 c.store.put(key,s)
 const row={type:'daily',venue:'us',id:'qa',at:t-30000}
 const market={day:s.day,at:row.at,facts}
 return {c,s,row,market}
}
for(const kind of ['us','crypto','mixed','tokens'])test(kind+' execution marks survive a permanent stop without committing fills',async ctx=>{
 const source={us,crypto:cr,mixed:m,tokens:x}[kind]
 ctx.mock.method(Date,'now',()=>t)
 const {c,s,row,market}=reviewFixture(source)
 const {raw}=trial(c,s),q={},grounds={}
 for(const k of keys(s)){
  const bid=s.prices[k]*.8,ask=bid*1.0001
  q[k]={bid,ask,bids:[[bid,1e9]],asks:[[ask,1e9]],at:t-3000}
  grounds[k]='Reduce'
 }
 const plan={action:'target',at:t-8000,weights:{},grounds}
 const provider={decide:()=>plan,propose:()=>plan,prices:()=>q,packetX:()=>market,proposeX:()=>plan,listing:()=>{},books:()=>q}
 const review=source===us||source===cr?run(c,row,()=>raw[c.kind],provider):
  source===m?reviewMixed(c,row,()=>raw,provider):reviewX(c,row,provider)
 await assert.rejects(review,/Stop/)
 const after=c.store.get(key)
 assert.equal(after.pending,undefined)
 assert.equal(after.history[0].status,'blocked')
 assert.equal(after.history[0].nav,after.book.nav)
 assert(!after.history[0].trades?.length&&!c.store.has('qa_quotes.json'))
 assert.deepEqual(after.book.positions,s.book.positions)
 assert.deepEqual(after.basisBySymbol,s.basisBySymbol)
 assert.equal(after.book.cash,s.book.cash)
 assert.equal(after.marked,t)
 assert(Math.abs(after.book.nav-40000)<1e-5)
 assert.equal(after.book.nav,after.hold.nav)
 assert(after.book.stopped&&after.book.maxDrawdown>19)
 const rebound=Object.fromEntries(keys(s).map(k=>[k,{bid:s.prices[k],at:t+1000}]))
 revalue(c,after,rebound,t+1000,'Rebound')
 assert(after.book.stopped&&after.book.maxDrawdown>19)
 check(c,after)
})
for(const invalid of [false,true])test(invalid?'Invalid execution depth cannot introduce a risk mark':'A refused increase retains the validated freeze and no fills',async ctx=>{
 ctx.mock.method(Date,'now',()=>t)
 const {c,s,row}=reviewFixture(cr),{raw,q}=trial(c,s),grounds={LINK:'Test'}
 for(const k of keys(s)){
  const bid=s.prices[k]*.91,ask=bid*1.0001
  q[k]={bid,ask,bids:[[bid,1e9]],asks:[[ask,1e9]],at:t-3000}
  grounds[k]='Reduce'
 }
 const plan={action:'target',at:t-8000,weights:{LINK:5},grounds}
 if(invalid)q.LINK.bids=[]
 const review=run(c,row,()=>raw.crypto,{decide:()=>plan,prices:()=>q})
 if(invalid)await assert.rejects(review,{code:'ERR_ASSERTION'})
 else await review
 const after=c.store.get(key)
 assert.equal(after.pending,undefined)
 assert.equal(after.history[0].status,'blocked')
 assert(!after.history[0].trades?.length)
 assert.deepEqual(after.book.positions,s.book.positions)
 assert.equal(after.marked,invalid?raw.crypto.at:t)
 assert.equal(after.risk,invalid?undefined:t)
 assert.equal(!!after.book.frozen,!invalid)
 check(c,after)
})
test('Mixed review records an opening drawdown before asking for a plan',async ctx=>{
 ctx.mock.method(Date,'now',()=>t)
 const {c,s,row}=reviewFixture(m),{raw}=trial(c,s)
 for(const v of ['us','crypto'])for(const f of Object.values(raw[v].facts))f.bid*=.8
 await assert.rejects(reviewMixed(c,row,()=>raw,{propose:()=>assert.fail('Unexpected decision')}),/Stop/)
 const after=c.store.get(key)
 assert.equal(after.pending,undefined)
 assert(after.book.stopped&&after.history[0].nav===after.book.nav)
})
test('A new mixed packet with one older exchange quote cannot overwrite a newer valuation or trigger a stop',async ctx=>{
 ctx.mock.method(Date,'now',()=>t)
 const {c,s,row}=reviewFixture(m),{raw}=trial(c,s)
 const saved=Object.fromEntries(keys(s).map(k=>[k,{bid:s.prices[k],at:t-5000}]))
 revalue(c,s,saved,t-5000,'Latest quote')
 c.store.put(key,s)
 for(const market of Object.values(raw)){
  market.at=t-1000
  for(const f of Object.values(market.facts))Object.assign(f,{bid:f.bid*.8,at:market.at})
 }
 const k=keys(s).at(-1)
 raw[c.select(k)].facts[k].at=t-33000
 await assert.rejects(reviewMixed(c,row,()=>raw,{propose:()=>assert.fail('Unexpected decision')}),/Regressing quote/)
 const after=c.store.get(key)
 assert.equal(after.pending,undefined)
 assert.equal(after.history[0].status,'blocked')
 for(const field of ['marked','book','hold','prices','priceTimes','checks'])assert.deepEqual(after[field],s[field])
})
for(const change of ['paused','expired','next day','none'])test('Token hold checks owner and evidence again with change '+change,async ctx=>{
 let now=change==='next day'?Date.parse('2026-12-21T23:59:59Z'):t
 ctx.mock.method(Date,'now',()=>now)
 const {c,row,market}=reviewFixture(x)
 row.at=market.at=now
 let paused=false
 c.owner=()=>({paused})
 const review=reviewX(c,row,{packetX:()=>market,proposeX:()=>{
  paused=change==='paused'
  now+=change==='expired'?600000:1000
  return {action:'hold',reason:'Wait',weights:{},grounds:{},at:now}
 }})
 if(change==='none')await review
 else await assert.rejects(review,{code:'ERR_ASSERTION'})
 const after=c.store.get(key)
 assert.equal(after.pending,undefined)
 assert.equal(after.history[0].status,change==='none'?'hold':'blocked')
 assert.equal(recentPlans(after).length,change==='none'?1:0)
})
test('Recovery requires a timely matching feed receipt before using cached equity notices',()=>{
 const at=t-60000
 const item={at,updated:at,title:'Notice',symbols:['MSFT'],impact:{symbol:'MSFT'}}
 const store=new Map([['news.json',{at,partial:false,items:[item]}]])
 assert.deepEqual(news(t,store),{available:false})
 for(const feed of [{at:t,ok:false},{at,ok:false},{at:t,ok:true},{at:at-1,ok:true},{at,ok:'true'},{at,ok:true,partial:true},{}]){
  store.set('feed.json',feed)
  assert.deepEqual(news(t,store),{available:false})
 }
 store.set('feed.json',{at,ok:true,partial:false})
 assert.deepEqual(news(t,store).items[0].symbols,['MSFT'])
 assert.deepEqual(news(at-1,store),{available:false})
 assert.deepEqual(news(at+75*60000+1,store),{available:false})
 store.set('news.json',{at,partial:true,items:[item]})
 store.set('feed.json',{at,ok:true,partial:true})
 assert.equal(news(t,store).partial,true)
})
test('Regular US session can reduce all five despite failed underwriting for additions',()=>{
 const {c,s}=reviewFixture(us),{raw,q}=trial(c,s),owner=c.owner()
 const market=assess(c,s,raw.us,owner)
 const weights=Object.fromEntries(keys(s).map(k=>[k,12]))
 const plan={action:'target',at:t-8000,weights,grounds:Object.fromEntries(keys(s).map(k=>[k,'review']))}
 const r=apply(c,s,raw.us,plan,q,t,owner,market)
 assert.equal(r.trades.length,5)
 assert(r.trades.every(t=>t.side==='sell'&&Number.isSafeInteger(t.qty)))
 check(c,s)
})
test('Closed US assets never finance token or crypto orders',()=>{
 const s=m.store.get(key),first=s.history[0],old=m.store.get('handover.json')
 assert.equal(first.status,'simulated')
 assert.equal(first.trades.length,4)
 assert(first.trades.every(t=>m.select(t.symbol)==='crypto'&&t.side==='sell'))
 for(const k of m.us.org.watch)if(old.lots[k])assert.equal(s.book.positions[k],old.lots[k].units)
 assert.deepEqual(m.open(first.completed),['crypto'])
 assert.throws(()=>rebalance(m,s,first,{action:'target',at:first.completed-5000,weights:{MSFT:10}}, {},{},{},first.completed,m.owner(),['crypto']))
 check(m,s)
})
test('One USD balance funds a new crypto position from a US sale in a two-session fixture',()=>{
 const opening=m.store.get('handover.json'),intake=m.store.get(key).history[0]
 const quantities=Object.fromEntries(Object.entries(opening.lots).map(([k,l])=>[k,l.units]))
 const prices=Object.fromEntries(Object.entries(opening.lots).map(([k,l])=>[k,{bid:l.bid,at:l.quoteAt}]))
 const s=start(m,quantities,prices,opening.at)
 assert(intake.completed<t)
 for(const trade of intake.trades){
  assert.equal(trade.side,'sell')
  s.book.cash+=trade.value-trade.fee
  s.book.positions[trade.symbol]=trade.after
  prices[trade.symbol]={bid:trade.bid,at:trade.at}
 }
 record(s,intake.trades)
 s.history.push(intake)
 s.day='2026-12-21'
 revalue(m,s,prices,intake.completed,'fixture')
 check(m,s)
 assert(Math.abs(s.book.cash-intake.cash)<1e-6)
 const old=s.book.cash,{raw,q}=trial(m,s)
 const owner=m.owner(),open=m.open(t)
 assert.deepEqual(open,['us','crypto'])
 raw.crypto.facts.ETH.medianUSD=1e9
 const markets=mixedMarket(m,s,raw,owner,open)
 assert(markets.crypto.facts.ETH.eligible)
 const p={action:'target',at:t-8000,weights:{ETH:13},grounds:Object.fromEntries(keys(s).map(k=>[k,'test']))}
 assert.throws(()=>rebalance(m,{...s,day:'2026-12-18'}, {},p,raw,markets,q,t,owner,open))
 const stale=structuredClone(q)
 stale.ETH.at=p.at-1
 assert.throws(()=>rebalance(m,s,{},p,raw,markets,stale,t,owner,open))
 const r=rebalance(m,s,{},p,raw,markets,q,t,owner,open)
 assert(r.trades.some(t=>t.side==='sell'&&m.select(t.symbol)==='us'))
 assert(r.trades.at(-1).side==='buy')
 assert(Math.abs(r.s.book.cash-old-r.trades.reduce((n,t)=>n+(t.side==='buy'?-t.value:t.value)-t.fee,0))<1e-6)
 check(m,r.s)
})
test('All inherited symbols receive a specific review and named tasks are routed to desks',()=>{
 for(const c of [m,us,cr,x]){
  const research=c.store.get('researchLatest.json'),s=c.store.get(key)
  assert.deepEqual(research.analysis.positions.map(x=>x.symbol).sort(),Object.keys(s.opening.lots).sort())
  assert(research.analysis.positions.every(x=>x.why&&x.risk&&x.revisit))
  const o=assign(c.org,research)
  for(const task of research.analysis.work)assert(o.desks.some(d=>d.job.includes(task.question)))
 }
})
test('Token book has distinct assets, prices and storage from cash equities',()=>{
 const s=x.store.get(key)
 assert.notEqual(us.store.root,x.store.root)
 assert.equal(Object.keys(s.opening.lots).length,7)
 assert.notEqual(s.opening.lots.GOOGL.bid,us.store.get(key).opening.lots.GOOGL.bid)
 assert.equal(x.org.feeBps,8)
 assert.equal(xNext(x,{...s,marked:0},Date.now()),undefined)
 check(x,s)
})
test('Four rows rendered, stale or tampered results cannot be represented as current',()=>{
 const out=storage(root+'qa')
 const now=Date.now()
 publish([us,cr,m,x],out,now)
 const results=out.get('results.json')
 const read=k=>k==='results.json'?results:[us,cr,m,x].find(c=>c.kind===k.split('/')[0]).store.get(key)
 read.meter=(kind,history,meterBytes)=>readMeter(root+kind,history,meterBytes).summary
 const data=recovering(now,read)
 assert.equal(data.length,4)
 assert(lines(data).join(' ').includes('xStocks'))
 assert.equal(recovering(now+100000,read),null)
 for(const field of ['fees','impact','fills','edge','ai','knownAI','unpriced','calls']){
  const saved=results.rows[0][field]
  results.rows[0][field]+=100
  assert.equal(recovering(now,read),null,field)
  results.rows[0][field]=saved
 }
})
checkCase('AI totals agree with call counts, available receipts and the known subtotal',()=>{
 const at=Date.parse('2026-12-29T16:00Z')
 const ledger={marked:at,day:'2026-12-29',history:[],opening:{nav:50000,originalUSD:50000/.9},hold:{nav:50000},book:{nav:50000,cash:0,fees:0,friction:0}}
 const row={asOf:at,nav:50000,delta:0,net:50000-50000/.9,hold:50000,edge:0,cash:0,fees:0,impact:0,records:0,calls:2,ai:1,knownAI:1,unpriced:0,missingMeter:false}
 const report=patch=>recovering(at,k=>k==='results.json'?{mode:'simulation-only',at,rows:['us','crypto'].map(kind=>({...row,kind,...patch}))}:ledger)
 assert.equal(report({})[0].ai,1)
 const old={calls:undefined,ai:undefined,knownAI:undefined,unpriced:undefined,missingMeter:undefined}
 assert.equal(report(old),null)
 const book=ledger.book
 ledger.book={nav:50000,cash:0}
 const legacy=report(old)
 assert.equal(legacy[0].missingMeter,true)
 assert.equal(legacy[0].ai,null)
 assert.equal(report({...old,ai:0}),null)
 ledger.book=book
 for(const patch of [{ai:2},{knownAI:2},{missingMeter:true},{unpriced:1},{ai:null},{ai:-1,knownAI:-1},{calls:0},{calls:1.5},{unpriced:-1,ai:null},{unpriced:2,ai:null},{unpriced:3,ai:null,knownAI:0},{missingMeter:'false'}])assert.equal(report(patch),null)
 for(const patch of [{unpriced:1},{missingMeter:true}]){
  const partial=report({...patch,ai:null})
  assert.equal(partial[0].ai,null)
  assert.equal(partial[0].knownAI,1)
  assert.match(lines(partial).join(' '),/1\.00 USD/)
 }
})
test('Recovery reconciles the exact meter prefix published with each portfolio',()=>{
 const profiles=[us,cr,m,x].map(source=>reviewFixture(source).c)
 const out=storage(mkdtempSync(join(tmpdir(),'ken-report-')))
 const store=kind=>profiles.find(c=>c.kind===kind).store
 const read=k=>k==='results.json'?out.get(k):store(k.split('/')[0]).get(key)
 read.meter=(kind,history,meterBytes)=>readMeter(store(kind).root,history,meterBytes).summary
 const receipt={id:'strong-both',day:'review',stage:'desk0',ok:true,start:t-1000,ms:1000,apiEquivalentUSD:.5}
 store('us').append(receipt)
 publish(profiles,out,t)
 const original=recovering(t,read)
 assert.deepEqual(original.map(r=>r.ai),[.5,0,0,0])
 store('us').append({...receipt,stage:'desk1',ms:1400})
 store('crypto').append({...receipt,stage:'ceo'})
 assert.deepEqual(recovering(t+1000,read),original)
 publish(profiles,out,t+1000)
 assert.deepEqual(recovering(t+1000,read).map(r=>r.ai),[1,.5,0,0])
 store('crypto').write('meter.ndjson',JSON.stringify({...receipt,stage:'ceo',apiEquivalentUSD:.9})+'\n')
 assert.equal(recovering(t+1000,read),null)
 store('crypto').write('meter.ndjson','')
 assert.equal(recovering(t+1000,read),null)
})
import {tokenTrades} from './tokens.mjs'
import {validateQuote} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {render} from '../Briefing-6M/brief.mjs'
test('Weekend Kraken fills use a post-decision USD token book and enough depth, no equity substitutes',()=>{
 const h=x.store.get(key).history[0],quotes=x.store.get('intake_quotes.json')
 assert(h.status==='simulated'&&h.trades.length===7)
 for(const t of h.trades){
  const q=quotes[t.symbol]
  validateQuote(q,h.completed,h.plan.at,60000)
  assert.equal(q.at,t.at);assert.equal(t.side,'sell')
  assert(t.qty<=q.bids.reduce((n,[,d])=>n+d,0)+1e-7)
  assert(Math.abs(t.value*.0008-t.fee)<1e-7)
  assert(t.reason&&t.qty>0)
 }
})
test('Token dust stays invested at bid and cannot turn into buying power',()=>{
 const a=x.store.get(key),q=x.store.get('intake_quotes.json')
 a.book.positions={MSTR:1e-8}
 a.book.cash=50000
 const before=structuredClone(a.book.positions)
 const trades=tokenTrades(x,a,{action:'target',weights:{},grounds:{MSTR:'fixture'}},q,{facts:{}},x.owner())
 assert(!trades.length)
 assert.deepEqual(a.book.positions,before)
 assert.equal(a.book.cash,50000)
 assert(a.book.nav>50000)
})
test('Joined Ken report includes each ledger only once with matching sources and figures',()=>{
 const out=storage(root+'qa'),now=Date.now()
 publish([us,cr,m,x],out,now)
 const read=k=>k==='results.json'?out.get(k):[us,cr,m,x].find(c=>c.kind===k.split('/')[0]).store.get(key)
 const recovery=recovering(now,read)
 const u={calls:0,tokens:0,usd:0}
 const text=render({monitors:[],broker:{ok:true,cryptoOrders:0,stockOrders:0},recovery,now:'test',news:{status:'checked'},usage:{all:u,news:u,board:0,desks:0}},{decision:'test',reason:'',changes:'',equities:'',watch:''},u)
 for(const label of ['US stocks','Crypto','Mixed portfolio','xStocks 24/7'])assert.equal(text.split('| '+label+' |').length,2)
 assert(text.includes('Recovery-6M/Status.html'))
})

test('Recovery brief only accepts matching opening marks and verified period differences',()=>{
 const now=Date.parse('2026-12-29T15:20:00Z')
 const ledger=cr.store.get(key)
 ledger.marked=now
 const r={...snapshot(cr,now),asOf:now,stale:false,period1:25,period7:null}
 const marks={opening:ledger.opening.at,seed:ledger.opening.seed,samples:[{at:now-86400000,nav:ledger.book.nav-25}]}
 const read=k=>k==='results.json'?{mode:'simulation-only',at:now,rows:[{...r,kind:'us'},r]}:
  k.startsWith('marks-')?marks:{...ledger,day:'2026-12-29'}
 assert.equal(recovering(now,read)?.[1].period1,25)
 r.period1=9999
 assert.equal(recovering(now,read),null)
 r.period1=25
 marks.opening++
 assert.equal(recovering(now,read),null)
})
