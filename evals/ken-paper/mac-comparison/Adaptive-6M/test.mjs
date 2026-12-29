import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {arm,dir,profile,mandate,evaluate,transact,hash} from './policy.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {empty} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {init,startReview,settleReview,summaryLast} from './daily.mjs'
import {claim,respond,nextEvent,pollMarket} from './events.mjs'
import {publish,reportLines} from './status.mjs'
const parse=f=>JSON.parse(readFileSync(join(dir,f)))
const tm=k=>Date.parse('2026-12-'+(k==='us'?'21':'20')+'T16:35:00Z')
const quote=(p,at)=>({bid:p,ask:p*1.0001,bids:[[p,10000]],asks:[[p*1.0001,10000]],at})
const proposal=(k,at,w=4)=>({at,action:'target',weights:{[k]:w},grounds:{[k]:'QA rationale'},reason:'QA',invalidation:'QA reverse'})
function setup(t,kind='crypto',now=tm(kind)){
 const tmp=mkdtempSync(join(tmpdir(),'ken-adaptive-'))
 t.after(()=>rmSync(tmp,{recursive:true,force:true}))
 const ctx=profile(kind)
 for(const k of ['store','live','src'])ctx[k]=storage(join(tmp,k))
 const {src,store,live,seed}=ctx
 const us=kind==='us',day=new Date(now).toISOString().slice(0,10)
 const m=parse('proof/'+kind+'/packet.json')
 m.at=now;m.day=day;m.review=true
 const quotes={}
 for(const [k,f] of Object.entries(m.facts)){
  quotes[k]=quote(60,now+3000)
  Object.assign(f,{at:now-200,bid:60,ask:60.006,eligible:false,last:new Date(now-86400000).toISOString().slice(0,10)})
 }
 const symbol=us?'MSFT':'ETH'
 if(us){
  const f=m.facts.MSFT
  Object.assign(f,{liquid:true,priceCeiling:75,technicalEligible:false,business:{asOf:day,currentReports:['sample'],scenarios:{base:100,downside:75}}})
  f.returns[63]=-18
  f.waves.change20=-6
  m.facts.SPY.waves.change20=4
  const rec={ticker:symbol,date:day,model:'gpt-6.3-astra',effort:'high',policy:m.policy,currentReports:['sample'],owner:{understands:true,durable:true,resilient:true,stewardship:true,resolution:'agree',evidence:['sample']},analyst:{quality:'pass',evidence:['sample']},review:{vote:'support',evidence:['sample']},valuation:{verified:true,ceiling:75,scenarios:f.business.scenarios}}
  src.put('companies.json',{MSFT:rec})
  src.put(day+'_input.json',{day,marketOpen:true,adjustment:'all',feed:'iex',actions:{from:day,through:day,complete:true,events:[]}})
 }
 src.put('seed.json',seed)
 live.put('ledger.json',{book:empty(),history:[]})
 init(ctx,now-10000)
 src.put(day+'_research.json',m)
 const owner=ctx.owner()
 const plan=proposal(symbol,now+1000)
 const baseline=()=>{src.put(day+'_book.json',quotes);src.put('journal.json',{books:{[arm]:empty()},history:[{day,at:now+3100,accounts:{[arm]:empty()},intents:{[arm]:{at:now+1500,action:'hold'}}}]})}
 const view=(book=empty(),applied=[],prior=[])=>evaluate(ctx,m,book,owner,applied,prior)
 const run=(book=empty(),order=plan,packet=view(book),at=now+4000)=>transact(ctx,book,packet,order,quotes,at,owner,'daily')
 return {ctx,m,now,day,quotes,plan,view,run,owner,baseline,src,store,symbol}
}
test('US settlement pins reviewed headlines while rechecking the approval and research',async t=>{
 const {ctx,now,day,plan,store,baseline}=setup(t,'us')
 let at=now
 ctx.news={has:()=>true,get:key=>key==='news.json'?{at,items:[],partial:false}:{ok:true,at}}
 await startReview(ctx,now,async()=>plan)
 const key='review_'+day+'.json',record=store.get(key)
 assert.equal(record.market.newsReview.status,'checked')
 at=now+2000
 baseline()
 const changed=structuredClone(record)
 changed.market.newsReview.status='missing'
 store.put(key,changed)
 assert.throws(()=>settleReview(ctx,now+4000),/Reviewed news changed/)
 store.put(key,record)
 assert(settleReview(ctx,now+4000))
 assert.equal(store.get(key).market.newsReview.asOf,now)
 assert(!settleReview(ctx,now+5000))
})
for(const kind of ['crypto','us']){
 test(kind+' permits independent entry, leaves original state intact',t=>{
  const {m,ctx,view,run,symbol}=setup(t,kind),before=hash(m),o=mandate(ctx.seed)
  assert(!m.facts[symbol].eligible)
  assert(view().facts[symbol].eligible)
  assert(!view().facts[m.benchmark].eligible)
  assert.equal(hash(m),before)
  assert(!JSON.stringify(o).includes('63 phiên dương'))
  assert(!JSON.stringify(o).includes('30 và 60 ngày dương'))
  const x=run();assert(x.trades.length===1&&x.book.positions[symbol]>0)
  assert(x.book.nav<50000&&x.book.cash>=50000*o.minCashPct/100)
  assert(kind==='us'?Number.isInteger(x.book.positions[symbol])&&x.book.fees===0:x.book.fees>0)
 })
 test(kind+' matched quote, immutable control, single settlement, closing',async t=>{
  const {ctx,now,day,plan,store,src,baseline}=setup(t,kind)
  assert(await startReview(ctx,now,async()=>plan))
  assert(!await startReview(ctx,now,async()=>assert.fail()))
  assert(!settleReview(ctx,now+2500))
  baseline()
  const old=hash(src.get('journal.json'))
  assert(settleReview(ctx,now+4000))
  assert.equal(store.get('daily.json').history[0].trades.length,1)
  assert(!settleReview(ctx,now+4500));assert.equal(hash(src.get('journal.json')),old)
  if(kind==='us'){
   const close=Date.parse(day+'T21:20:00Z'),j=src.get('journal.json')
   j.history[0].closed=close
   src.put('journal.json',j)
   src.put(day+'_close.json',{day,feed:'iex',adjustment:'raw',bars:{MSFT:{t:day+'T18:00:00Z',c:66}}})
   assert(settleReview(ctx,close+100))
   assert(store.get('daily.json').book.nav>50000);assert(!settleReview(ctx,close+500))
  }
  if(kind==='us'){
   publish([ctx],store,{at:now+5000,markets:[]})
   assert.equal(store.get('results.json').rows[0].delta,null)
  }
  publish([ctx],store,{at:kind==='us'?Date.parse(day+'T21:20:05Z'):now+5000,markets:[]})
  assert(reportLines(store.get('results.json')).length>4)
  assert(store.get('results.json').rows[0].delta!==null)
 })
 test(kind+' stale, pre-decision and revised data cannot execute',async t=>{
  const {ctx,run,now,plan,quotes,symbol,baseline,src,day,m}=setup(t,kind)
  assert.throws(()=>run(empty(),plan,undefined,now+200000))
  quotes[symbol].at=now
  assert.throws(()=>run())
  await startReview(ctx,now,async()=>plan)
  baseline()
  assert.throws(()=>settleReview(ctx,now+4500))
  m.facts[symbol].ask=73;src.put(day+'_research.json',m)
  assert.throws(()=>settleReview(ctx,now+4500))
 })
 test(kind+' owner pause, avoided name, changed instructions, freeze, stop and size',t=>{
  const {ctx,run,plan,view,symbol,owner,quotes}=setup(t,kind)
  owner.paused=true;assert(!view().facts[symbol].eligible)
  owner.paused=false;owner.avoid=[symbol];assert(!view().facts[symbol].eligible)
  owner.avoid=[]
  for(const changes of [{frozen:true,peak:54000},{stopped:true},{peak:65000}]){
   assert(!run({...empty(),...changes}).trades.length)
  }
  assert(!run(empty(),proposal(symbol,plan.at,21)).trades.length)
  quotes[symbol].ask=61;quotes[symbol].asks=[[61,1]]
  assert(!run().trades.length)
  ctx.owner=()=>({...owner,version:1})
  assert.throws(()=>run())
 })
 test(kind+' still marks held positions during a failed daily settlement, without claiming a new event',async t=>{
  const {ctx,store,src,day,now,plan,owner,baseline,symbol}=setup(t,kind)
  const stamp=now+4000
  t.mock.method(Date,'now',()=>stamp)
  await startReview(ctx,now,async()=>plan)
  baseline()
  ctx.owner=()=>({...owner,version:owner.version+1})
  const s=store.get('intraday.json')
  s.marked=now-60000
  Object.assign(s.book,{cash:40000,positions:{[symbol]:100}})
  store.put('intraday.json',s)
  ctx.live.put('ledger.json',{history:[{at:now,signal:{at:now,symbol},version:owner.version+1}]})
  const jobs=[],issues=[]
  const tick=(at=stamp)=>pollMarket(ctx,stamp,{
   daily:settleReview,feed:{get:()=>({at,rows:[{market:kind,active:true}]})},
   once:(_,stage,fn)=>jobs.push({stage,fn}),warn:(_,stage,error)=>issues.push({stage,error}),
   quote:async()=>({[symbol]:quote(10,stamp)})
  })
  src.put('seed.json',{...ctx.seed,capitalUSD:0})
  tick()
  assert.match(issues.pop().error.message,/Mandate changed/)
  src.put('seed.json',ctx.seed)
  if(kind==='us'){
   const input=src.get(day+'_input.json')
   src.put(day+'_input.json',{...input,marketOpen:false})
   tick()
   assert.equal(issues.pop().stage,'daily')
   assert.equal(store.get('intraday.json').day,undefined)
   src.put(day+'_input.json',input)
  }
  tick(stamp-90001)
  assert.equal(jobs.length,0)
  tick()
  assert.deepEqual(jobs.map(j=>j.stage),['mark'])
  await jobs.pop().fn()
  tick()
  assert.deepEqual(issues.map(i=>i.stage),['daily','daily','daily'])
  assert.equal(jobs.length,0)
  const result=store.get('intraday.json')
  assert.equal(result.marked,stamp)
  assert.equal(result.book.nav,41000)
  assert(result.book.stopped)
  assert.deepEqual(result.history,[])
  assert.deepEqual(store.get('daily.json').history,[])
 })
}
test('Crypto can buy despite two negative periods and can exit if no longer eligible',t=>{
 const {ctx,view,m,run,now,quotes,plan}=setup(t)
 assert([30,60].every(n=>m.facts.ETH.returns[n]<0))
 const open=run()
 assert(open.trades[0].side==='buy')
 m.facts.ETH.drawdown=26
 assert(!run().trades.length)
 const sell=transact(ctx,open.book,view(open.book),{...plan,weights:{}},quotes,now+5000,ctx.owner(),'daily')
 assert.equal(sell.trades[0].side,'sell')
 assert.deepEqual(sell.book.positions,{})
 m.facts.ETH.drawdown=1;m.facts.ETH.medianUSD=19999999
 assert(!view().facts.ETH.eligible)
 m.facts.ETH.medianUSD=2e7;m.facts.ETH.last='2026-12-01'
 assert(!view().facts.ETH.eligible)
})
test('US independent of stress cutoffs and momentum, no exception for impairment, missing facts, split or valuation',t=>{
 const {src,m,view,run,quotes,plan}=setup(t,'us')
 for(const b of [-10,-9.99,4])for(const a of [-20,-19.99,2]){
  m.facts.SPY.waves.change20=b;m.facts.MSFT.waves.change20=a
  assert(view().facts.MSFT.eligible)
 }
 assert(!view().facts.MSFT.mature)
 assert(view(empty(),[],['MSFT']).facts.MSFT.mature)
 assert(run(empty(),proposal('MSFT',plan.at,14)).trades[0].value<=2500)
 assert(!view(empty(),[{ticker:'MSFT',detail:{kind:'split'}}]).facts.MSFT.eligible)
 const old=m.filings.MSFT
 m.filings.MSFT={unavailable:true};assert(!view().facts.MSFT.eligible);m.filings.MSFT=old
 quotes.MSFT=quote(75,quotes.MSFT.at);assert(!run().trades.length)
 const p=src.get('companies.json')
 p.MSFT.owner.durable=false;src.put('companies.json',p);assert(!view().facts.MSFT.eligible)
})
test('Intraday event, post-decision bid and duplicate event',async t=>{
 const now=Date.now(),{ctx,m,store}=setup(t,'crypto',now)
 let calls=0
 const e={at:now,version:0,signal:{symbol:'ETH',at:now}}
 const feeds={packet:async()=>m,reason:async()=>{calls++;return proposal('ETH',Date.now())},prices:async()=>({ETH:quote(60,Date.now())})}
 await respond(ctx,e,{},feeds)
 await respond(ctx,e,{},feeds)
 const x=store.get('intraday.json')
 assert.equal(calls,1);assert.equal(x.history.length,1);assert(x.book.positions.ETH>0)
 assert.equal(claim(ctx,x,{...e,at:now+1},now+100000).status,'skipped')
})
test('a failed execution never supplies a thesis to the next screening',async t=>{
 const {ctx,m,now,store}=setup(t)
 t.mock.method(Date,'now',()=>now+3)
 const event=at=>({at,version:0,signal:{at,symbol:'ETH'}})
 const feeds={packet:async()=>m,reason:async()=>proposal('ETH',now+3),prices:async()=>{throw Error('No quote')}}
 await assert.rejects(respond(ctx,event(now),{},feeds),/No quote/)
 assert.equal(store.get('intraday.json').history[0].plan.reason,'QA')
 let last
 await respond(ctx,event(now+1),{},{...feeds,reason:async(...args)=>{
  last=args[5]
  return {action:'hold',at:now+3,reason:'Accepted'}
 }})
 assert.deepEqual(last,[])
 const daily={at:now,review:true,plan:{action:'hold',reason:'Daily'}}
 const history=store.get('intraday.json').history
 assert.deepEqual(summaryLast([daily,...history,{...daily,blocked:[{blocked:'ineligible'}]},
  {...history[1],status:'interrupted'},{...history[1],completed:now+5}],now+3).map(x=>x.reason),['Daily','Accepted'])
})
test('earlier risk decisions require a matching quote, claim and decision time even after newer skips',()=>{
 const risk={at:10,completed:15,controlAt:9,id:'evt_risk_9',signal:{symbol:'ETH',at:9,risk:true,ownRisk:true},
  status:'hold',plan:{action:'hold',at:12,reason:'Risk review'}}
 const latest=[{at:16,status:'skipped'},{at:17,completed:18,status:'blocked'}]
 const prior=changes=>summaryLast([{...risk,...changes},...latest],20).map(r=>r.reason)
 assert.deepEqual(prior({}),['Risk review'])
 assert.deepEqual(prior({id:'evt_9'}),['Risk review'])
 for(const patch of [{plan:{...risk.plan,at:16}},{plan:{...risk.plan,at:9}},{completed:21},{id:'evt_10'},
  {signal:{...risk.signal,at:8}},{signal:{...risk.signal,risk:false}},{signal:{...risk.signal,symbol:''}},
  {signal:{...risk.signal,observationOnly:true}},{controlAt:8},{blocked:[{blocked:'drawdown'}]}]){
  assert.deepEqual(prior(patch),[])
 }
})
test('policy import and listener have no submission path',()=>{
 for(const file of ['events','daily','policy','listener','status']){
  const body=readFileSync(join(dir,file+'.mjs'),'utf8')
  assert.doesNotMatch(body,/place_.*order|\.mirror\(|connect\(true\)|from '[^']*(?:broker|monitor\/paper)\.mjs'/)
  assert.doesNotMatch(body,/\b(?:src|live)\.(?:put|write|append)\(/)
 }
})
test('US sector cap, mandatory USD reserve and last-minute entry price',t=>{
 const {ctx,now,owner,quotes,view}=setup(t,'us')
 const market=view()
 for(const k of ['MSFT','GOOGL','COST','JPM','XOM','XLV','XLI','VTI'])Object.assign(market.facts[k],{eligible:true,mature:true,priceCeiling:75})
 const go=weights=>transact(ctx,empty(),market,{at:now+500,action:'target',weights,grounds:Object.fromEntries(Object.keys(weights).map(k=>[k,'QA only']))},quotes,now+5000,owner,'daily')
 assert.equal(go({MSFT:15,GOOGL:14}).trades.length,2) // Current classifications differ.
 const sectors=ctx.seed.companies[arm].sectors
 sectors.GOOGL=sectors.MSFT // Controlled shared sector.
 assert.equal(go({MSFT:15,GOOGL:14}).trades.length,0)
 assert.equal(go({MSFT:10,GOOGL:12}).trades.length,2)
 assert.equal(go({MSFT:13,GOOGL:13,COST:13,JPM:13,XOM:13,XLV:13,XLI:13}).trades.length,0)
 assert.equal(go({MSFT:12,VTI:15}).trades.length,0)
})
test('Crypto limit on number of simultaneous positions and reserve even under slippage',t=>{
 const {ctx,now,owner,quotes,view}=setup(t)
 const m=view()
 const names=mandate(ctx.seed).watch.slice(0,5)
 for(const k of names)m.facts[k].eligible=true
 const check=n=>transact(ctx,empty(),m,{action:'target',at:now+1000,weights:Object.fromEntries(names.slice(0,n).map(k=>[k,n===5?14:20])),grounds:Object.fromEntries(names.slice(0,n).map(k=>[k,'QA only']))},quotes,now+4000,owner,'daily')
 assert.equal(check(5).trades.length,0)
 assert(check(4).book.cash>=10000-1e-6)
})
test('No reopen or double account after loss of records, interrupted analysis is not retried',async t=>{
 const {ctx,store,now}=setup(t)
 await assert.rejects(startReview(ctx,now,async()=>{throw Error('simulated interruption')}))
 assert(!await startReview(ctx,now,async()=>assert.fail()))
 assert.equal(store.get('review_2026-12-20.json').status,'failed')
 const before=hash(store.get('daily.json'))
 init(ctx,now+100)
 assert.equal(before,hash(store.get('daily.json')))
 ctx.seed.capitalUSD=1000
 assert.throws(()=>init(ctx,now+200))
})
test('Later changes and model veto cannot be replaced by older forecasts',t=>{
 const {src,view,m}=setup(t,'us')
 assert(view().facts.MSFT.eligible)
 const d=src.get('companies.json')
 d.MSFT.review.vote='insufficient'
 src.put('companies.json',d)
 assert(!view().facts.MSFT.eligible)
 d.MSFT.review.vote='support'
 d.MSFT.valuation.scenarios.downside=55
 src.put('companies.json',d)
 assert(!view().facts.MSFT.eligible)
 d.MSFT.valuation.scenarios.downside=75
 d.MSFT.date='2026-10-02'
 m.facts.MSFT.business.asOf=d.MSFT.date
 src.put('companies.json',d)
 assert(!view().facts.MSFT.eligible)
})
test('No retroactive settlements, no reused opening cash after missed UTC day',async t=>{
 const {ctx,src,now,m,plan,baseline}=setup(t)
 const next=now+86400000,newDay=new Date(next).toISOString().slice(0,10)
 src.put(newDay+'_research.json',{...m,day:newDay,at:next})
 await assert.rejects(startReview(ctx,next,async()=>plan))
 await startReview(ctx,now,async()=>({...plan,at:now+4000}))
 baseline()
 assert.throws(()=>settleReview(ctx,now+6000))
})
test('Branch attribution and report text are not conflated',async t=>{
 const {describe,reportLines,extra}=await import('./brief-bridge.mjs')
 const {ctx,store,now,plan,baseline}=setup(t)
 await startReview(ctx,now,async()=>plan);baseline();settleReview(ctx,now+4000)
 publish([ctx],store,{at:now+4400,markets:[]})
 const s=store.get('results.json')
 assert.equal(describe(s,now+8000).current[0].eligible.includes('ETH'),true)
 assert.equal(describe(s,now+4*3600000).current.length,1)
 assert.equal(describe(s,now+4*3600000,now+3600000).current.length,0)
 assert.equal(describe(s,now+73*3600000).current.length,0)
 assert.match(extra,/ONLY to the original crypto/)
 assert(!reportLines({stale:true}).join(' ').includes('50.000'))
 assert.equal(describe({stale:true},now).status,'unavailable')
})

test('historical cash marks cannot describe the current book after a gap',async t=>{
 const {describe}=await import('./brief-bridge.mjs')
 const {ctx,store,now,baseline,plan}=setup(t)
 await startReview(ctx,now,async()=>plan);baseline();settleReview(ctx,now+4000)
 publish([ctx],store,{at:now+86400000,markets:[]})
 const s=store.get('results.json'),daily=s.rows[0]
 assert(daily.gap&&daily.unpriced)
 assert.equal(daily.delta,null)
 assert.equal(describe(s,now+86400000).current.length,0)
 assert.match(readFileSync(join(store.root,'Status.html'),'utf8'),/Coverage gap/)
})
test('Status shows a stale live feed even with two cash-only books',async t=>{
 const {ctx,store,now}=setup(t)
 publish([ctx],store,{at:now,markets:[{market:ctx.kind,quotes:{status:'stale',current:0,total:9}}]})
 const intraday=store.get('results.json').rows.find(r=>r.mode==='intraday')
 assert(intraday.unpriced)
 assert.equal(intraday.delta,null)
 assert.match(readFileSync(join(store.root,'Status.html'),'utf8'),/Fresh quotes · 0\/9 · Data unavailable/)
})

test('only uniquely paired signals count, and two blocked reviews are not two holds',async()=>{
 const {pairedSignals}=await import('./status.mjs')
 const one=(at,status='hold')=>({at,completed:at+2,signal:{symbol:'BTC',at},version:2,status})
 const adapt=r=>({...r,controlVersion:r.version,controlAt:r.at,plan:r.status==='hold'?{action:'hold'}:undefined})
 const rows=[one(1),one(10),one(20,'blocked'),one(30),one(40)]
 const pair=rows.slice(1).map(adapt)
 pair[2].status='blocked'
 pair[3].signal={symbol:'ETH',at:40}
 const result=pairedSignals(rows,pair,5,50)
 assert.equal(result.last,undefined)
 assert.deepEqual(result.counts,{unsettled:0,matched:3,bothDecided:1,bothHeld:1,bothBlocked:1,unverifiedVersion:0,unmatchedControl:1,unmatchedAdaptive:1})
 for(const invalid of [[pair[0],pair[0]],[{...pair[0],version:3}],[{...pair[0],at:51}]]){
  assert.equal(pairedSignals(rows,invalid,5,50).counts.matched,0)
 }
 assert.equal(pairedSignals([...rows,one(10)],[pair[0]],5,50).counts.matched,0)
 assert.equal(pairedSignals(rows,[{...pair[0],completed:51}],5,50).counts.bothDecided,0)
 assert.equal(pairedSignals(rows,[{...pair[0],version:undefined}],5,50).counts.unverifiedVersion,1)
})

test('a changed daily control book cannot silently produce a strategy comparison',async t=>{
 const {ctx,src,store,now,plan,baseline}=setup(t)
 await startReview(ctx,now,async()=>plan)
 baseline()
 settleReview(ctx,now+4500)
 const j=src.get('journal.json')
 j.history[0].accounts[arm].nav++
 src.put('journal.json',j)
 publish([ctx],store,{at:now+5000,markets:[]})
 const r=store.get('results.json').rows[0]
 assert.equal(r.pending,true)
 assert.equal(r.delta,null)
 assert.equal(r.deltaNetAI,null)
})
test('a settled no-fill refusal preserves later matched NAV and metered comparisons',t=>{
 const {ctx,store,now}=setup(t)
 const control=[now,now+10].map(at=>({id:'evt_'+at,at,completed:at+2,status:'hold',version:0,
  signal:{at,symbol:'ETH'},plan:{action:'hold'},reason:'Valid hold'}))
 const adaptive=control.map(r=>({...r,controlAt:r.at,controlVersion:r.version}))
 Object.assign(control[0],{plan:{action:'target',weights:{ETH:10}},attempts:[{blocked:'ineligible'}],reason:'Refused thesis'})
 for(const row of control){
  const call={id:arm,day:row.id,start:row.at,ms:1,stage:'ceo',usage:{input:10,output:2}}
  ctx.live.append({...call,apiEquivalentUSD:.25})
  store.append({...call,apiEquivalentUSD:.125})
 }
 ctx.live.put('ledger.json',{book:empty(),history:control})
 store.put('intraday.json',{book:empty(),history:adaptive,lastSignal:now+10})
 publish([ctx],store,{at:now+20,markets:[]})
 const row=store.get('results.json').rows[1]
 assert.equal(row.paired.matched,2)
 assert.equal(row.paired.bothDecided,1)
 assert.equal(row.paired.bothHeld,1)
 assert.equal(row.paired.unsettled,0)
 assert.equal(row.latest.old,'Valid hold')
 assert.equal(row.delta,0)
 assert.equal(row.deltaNetAI,.25)
})

test('unsettled pairs defer comparison, a later settled pair stays visible despite independent risk events',async t=>{
 const {ctx,store,now}=setup(t)
 const {describe}=await import('./brief-bridge.mjs')
 const at=now+10,signal={symbol:'ETH',at}
 const control={signal,at,completed:at+5,status:'hold',version:0}
 const adaptive={...control,id:'evt_'+at,controlVersion:control.version,controlAt:at,plan:{action:'hold'}}
 function snapshot(left,right){
  ctx.live.put('ledger.json',{book:empty(),history:[left]})
  store.put('intraday.json',{book:empty(),lastSignal:at,history:right})
  publish([ctx],store,{at:at+8,markets:[]})
  return store.get('results.json').rows[1]
 }
 const prior={...adaptive,at:at-5,controlAt:at-5,signal:{at:at-5,symbol:'ETH',ownRisk:true}}
 store.append({id:arm,day:'evt_'+at,stage:'ceo',start:at+20,apiEquivalentUSD:1})
 for(const r of [snapshot({...control,completed:at+9},[adaptive]),snapshot(control,[{...adaptive,completed:null}])]){
  assert(r.pending)
  assert.equal(r.delta,null)
  assert.equal(r.deltaNetAI,null)
  assert.equal(r.paired.unsettled,1)
  assert.equal(describe({rows:[r]},at+8,now).current.length,0)
 }
 const current=snapshot(control,[prior,adaptive])
 assert(!current.pending)
 assert.equal(current.delta,null)
 assert.equal(current.paired.unmatchedAdaptive,1)
 assert.equal(describe({rows:[current]},at+8,now).current.length,1)
 const valid=snapshot(control,[adaptive])
 assert.equal(valid.B.ai.calls,0)
 // The only receipt is in the future. A settled decision cannot prove that it cost zero.
 assert.equal(valid.delta,0)
 assert.equal(valid.deltaNetAI,null)
 store.append({id:arm,day:'evt_'+at,stage:'ceo',start:at+1,apiEquivalentUSD:0,usage:{input:80,output:40}})
 const metered=snapshot(control,[adaptive])
 assert.equal(metered.B.ai.calls,1)
 assert.equal(metered.B.ai.tokens,120)
 assert.equal(metered.deltaNetAI,0)
 const original={...control,id:'controlOne',plan:{action:'hold'}}
 ctx.live.put('strong-both_controlOne_ceo.json',original.plan)
 const unpaid=snapshot(original,[adaptive])
 assert.equal(unpaid.delta,0)
 assert.equal(unpaid.A.ai.usd,null)
 assert.equal(unpaid.deltaNetAI,null)
 assert.match(store.get('results.json').rows[1].mode,/intraday/)
 assert.match(readFileSync(join(store.root,'Status.html'),'utf8'),/Unknown/)
 ctx.live.append({id:arm,day:original.id,stage:'ceo',start:at+1,apiEquivalentUSD:.05,usage:{input:20,output:5}})
 assert.equal(snapshot(original,[adaptive]).deltaNetAI,.05)
})

test('US closes and active balances require matching settled books',async t=>{
 const {ctx,store,now,plan,day,baseline,src}=setup(t,'us')
 await startReview(ctx,now,async()=>plan)
 baseline()
 assert(settleReview(ctx,now+4000))
 const end=Date.parse(day+'T21:05:00Z'),control=src.get('journal.json'),daily=store.get('daily.json')
 function snapshot(a,b){
  control.history[0].closed=a
  daily.history[0].closed=b
  src.put('journal.json',control)
  store.put('daily.json',daily)
  publish([ctx],store,{at:end,markets:[]})
  return store.get('results.json').rows[0]
 }
 for(const stamp of [undefined,now-1,now+60000,String(end),end+1]){
  for(const row of [snapshot(stamp,stamp),snapshot(stamp,end),snapshot(end,stamp)]){
   assert(row.gap)
   assert.equal(row.delta,null)
   assert.equal(row.deltaNetAI,null)
  }
 }
 control.history[0].accounts[arm].trades=[]
 control.history[0].accounts[arm].attempts=[]
 daily.history[0].control=structuredClone(control.history[0].accounts[arm])
 const valid=snapshot(end-1,end)
 assert.notEqual(valid.delta,null)
 assert.equal(valid.latest.stamp,end)
 control.books[arm].nav-=5000
 assert.equal(snapshot(end-1,end).delta,null)
 control.books[arm].nav+=5000
 daily.book.nav+=10000
 assert.equal(snapshot(end-1,end).delta,null)
})

test('a failed daily panel surfaces both unpriced seats without settling or replaying',async t=>{
 const {ctx,store,now,day}=setup(t)
 t.mock.method(Date,'now',()=>now+50)
 await assert.rejects(startReview(ctx,now,async()=>{
  for(const stage of ['board0','board1'])store.append({id:arm,day,stage,start:now,ms:12,ok:false,failure:'provider-timeout'})
  throw Error('synthetic')
 }))
 publish([ctx],store,{at:now+60,markets:[]})
 const row=store.get('results.json').rows[0]
 assert.equal(row.decisions,0)
 assert.equal(row.flagged,1)
 assert.equal(row.latest.status,'blocked')
 assert.equal(row.latest.issue.failed,2)
 assert.equal(row.latest.issue.usage.unpriced,2)
 assert.equal(row.delta,null)
 assert.equal(store.get('daily.json').history.length,0)
 assert(!await startReview(ctx,now+80,async()=>assert.fail()))
 publish([ctx],store,{at:now+86400000,markets:[]})
 const later=store.get('results.json').rows[0]
 assert.equal(later.flagged,1)
 assert.equal(later.latest.day,day)
 assert.notEqual(later.required,day)
 assert.equal(later.latest.issue.failed,2)
 assert.equal(later.delta,null)
})

test('briefing uses the later receipt, excludes blocked theses and missing holds',async t=>{
 const {describe}=await import('./brief-bridge.mjs')
 const {ctx,store,now}=setup(t)
 const base={at:now,completed:now+30,version:0,status:'hold',reason:'control thesis',signal:{at:now-1,symbol:'ETH'}}
 const shadow={...base,at:now+1,completed:now+20,controlAt:now,controlVersion:base.version,plan:{action:'hold',reason:'adaptive thesis'}}
 function read(left,right,at=now+40,since=now+25){
  ctx.live.put('ledger.json',{book:empty(),history:[left]})
  store.put('intraday.json',{book:empty(),lastSignal:now,history:[right]})
  publish([ctx],store,{at,markets:[]})
  const row=store.get('results.json').rows[1]
  return {row,current:describe({rows:[row]},at,since).current}
 }
 assert.equal(read(base,shadow,now+10,now-1).row.decisions,0)
 assert.equal(read(base,shadow,now+25,now-1).current.length,0)
 assert.equal(read(base,shadow).current[0].pairedControl,'control thesis')
 const target={action:'target',weights:{ETH:5}}
 const fill={qty:2,price:60}
 for(const execution of [{attempts:[{blocked:'ineligible'}]},{trades:[{refused:true}]}]){
  const refused=read({...base,plan:target,...execution},shadow)
  assert.equal(refused.row.paired.matched,1)
  assert.equal(refused.row.paired.bothDecided,0)
  assert.equal(refused.row.paired.bothHeld,0)
  assert.equal(refused.row.paired.unsettled,0)
  assert.equal(refused.row.pending,false)
  assert.equal(refused.row.latest.old,undefined)
  assert.equal(refused.current[0].controlStatus,'blocked')
  assert.equal(refused.current[0].pairedControl,undefined)
  assert.equal(read({...base,plan:target,...execution},{...shadow,status:'blocked'}).row.paired.bothBlocked,1)
 }
 for(const patch of [{completed:undefined},{completed:now+60},{plan:{...target,at:now+31}},
  {status:'filled',trades:[fill,{refused:true}]},{trades:[fill]},{trades:[{}]},{trades:[{refused:true,qty:1}]}]){
  const uncertain=read({...base,plan:target,attempts:[{blocked:'ineligible'}],...patch},shadow)
  assert.equal(uncertain.row.paired.unsettled,1)
  assert.equal(uncertain.row.paired.bothDecided,0)
  assert.equal(uncertain.row.delta,null)
  assert.equal(uncertain.current.length,0)
 }
 const filled=read({...base,status:'filled',trades:[fill],plan:target},shadow)
 assert.equal(filled.row.paired.bothDecided,1)
 assert.equal(filled.row.paired.bothHeld,0)
 assert.equal(filled.current[0].pairedControl,'control thesis')
 const unknown=read(base,{...shadow,version:undefined})
 assert.equal(unknown.row.paired.unverifiedVersion,1)
 assert.equal(unknown.row.delta,null)
 assert.equal(unknown.current[0].pairedControl,undefined)
 assert.equal(unknown.current[0].controlStatus,undefined)
 const {controlVersion:_controlVersion,...legacy}=shadow
 for(const r of [legacy,{...legacy,status:'skipped',completed:undefined},{...legacy,status:'interrupted'}]){
  const unverified=read(base,r)
  assert.equal(unverified.row.paired.matched,1)
  assert.equal(unverified.row.paired.unverifiedVersion,1)
  assert.equal(unverified.row.paired.bothDecided,0)
  assert.equal(unverified.row.delta,null)
  assert.equal(unverified.current[0]?.pairedControl,undefined)
  assert.equal(unverified.current[0]?.controlStatus,undefined)
 }
 const signal={...base.signal,observationOnly:true}
 const seen=read({...base,signal},{...shadow,signal,version:undefined,status:'skipped',completed:undefined,plan:undefined})
 assert.equal(seen.current[0].controlStatus,undefined)
 assert.equal(seen.current[0].pairedControl,undefined)
 assert.equal(seen.row.paired.bothHeld,0)
 assert.equal(seen.row.paired.unverifiedVersion,1)
 assert.equal(seen.row.delta,null)
 assert.equal(seen.row.latest.status,'observed')
 const {pairedSignals}=await import('./status.mjs')
 const obs={...base,at:now-50,completed:now-20,signal:{...signal,at:now-52}}
 const skip={at:now-35,controlAt:obs.at,signal:obs.signal,status:'skipped',controlVersion:0,version:0}
 const {counts}=pairedSignals([obs,base],[skip,shadow],now-90,now+40)
 assert.deepEqual([counts.unsettled,counts.unverifiedVersion,counts.matched,counts.bothHeld],[0,0,2,1])
 const failed={...obs,status:'blocked',error:'timeout'}
 const checkObservation=r=>pairedSignals([r,base],[skip,shadow],now-90,now+40).counts
 assert.deepEqual(checkObservation(failed),counts)
 for(const patch of [{completed:undefined},{completed:now+50},{trades:[{}]},{plan:{action:'hold'}}]){
  assert.equal(checkObservation({...failed,...patch}).unsettled,1)
 }
 const invalidHold=read({...base,signal},{...shadow,signal})
 assert.equal(invalidHold.row.decisions,0)
 assert.equal(invalidHold.row.delta,null)
 assert.equal(invalidHold.current.length,0)
 assert.equal(read(base,shadow,now+60,now+40).current.length,0)
 const inconsistent=read({...base,plan:{action:'hold',weights:{ETH:10}}},shadow)
 assert.equal(inconsistent.row.paired.bothHeld,0)
 assert.equal(inconsistent.row.delta,null)
 assert.equal(inconsistent.current.length,0)
 for(const patch of [{weights:{ETH:1}},{grounds:{ETH:'unsupported'}}]){
  const legacy=read(base,{...shadow,plan:{...shadow.plan,...patch,invalidation:'legacy reversal'}})
  assert.equal(legacy.row.decisions,0)
  assert.equal(legacy.row.latest.status,'invalid')
  assert.equal(legacy.current.length,0)
  assert.equal(legacy.row.latest.reverse,undefined)
  assert.match(legacy.row.latest.reason,/Inconsistent plan/)
  assert.doesNotMatch(JSON.stringify(legacy.row.latest),/adaptive thesis|legacy reversal/)
 }
 const blocked=read({...base,status:'blocked'},shadow).current[0]
 assert.equal(blocked.controlStatus,'blocked')
 assert.equal(blocked.pairedControl,undefined)
 const rejected=read(base,{...shadow,status:'blocked',blocked:[{reason:'drawdown'}]})
 assert.equal(rejected.current[0].pairedControl,'control thesis')
 assert.equal(rejected.current[0].reason,'drawdown')
 for(const plan of [undefined,{action:'hold',weights:{ETH:12}},{action:'hold',grounds:{ETH:'buy'}}]){
  const {row,current}=read(base,{...shadow,plan})
  assert.equal(row.decisions,0)
  assert.equal(row.paired.bothDecided,0)
  assert.equal(row.delta,null)
  assert.equal(current.length,0)
 }
})

test('dossiers must identify the security and holds may not allocate',async t=>{
 const {src,view,ctx,now,plan,store}=setup(t,'us')
 const companies=src.get('companies.json')
 companies.MSFT.ticker='OTHER'
 src.put('companies.json',companies)
 assert.equal(view().facts.MSFT.eligible,false)
 await assert.rejects(startReview(ctx,now,async()=>({...plan,action:'hold'})),/Conflicting plan/)
 assert.equal(store.get('daily.json').history.length,0)
})

test('an owner version is observed here, never copied from a control signal',async t=>{
 const {ctx,store,owner,now}=setup(t)
 const event={at:now,version:0,signal:{symbol:'ETH',at:now}}
 ctx.owner=()=>({...owner,version:1})
 t.mock.method(Date,'now',()=>now+2)
 await assert.rejects(respond(ctx,event,{},{}),/Owner policy changed/)
 const history=store.get('intraday.json').history
 assert.equal(history[0].version,1)
 ctx.live.put('ledger.json',{book:empty(),history:[{...event,status:'hold',completed:now+1}]})
 publish([ctx],store,{at:now+4,markets:[]})
 const row=store.get('results.json').rows[1]
 assert.equal(row.paired.matched,0)
 assert.equal(row.delta,null)
 const stale=claim(ctx,store.get('intraday.json'),{...event,at:now+1},now+100000)
 assert.equal(stale.status,'skipped')
 assert.equal(stale.version,undefined)
 const own={...event,at:now+1,version:1,signal:{symbol:'ETH',at:now+1,risk:true,ownRisk:true}}
 const ownClaim=claim(ctx,store.get('intraday.json'),own,now+2)
 assert.equal(Object.hasOwn(ownClaim,'controlVersion'),false)
 const observation={...event,at:now+1,signal:{...event.signal,observationOnly:true}}
 const observe=()=>claim(ctx,store.get('intraday.json'),observation,now+2)
 assert.equal(observe().version,1)
 ctx.owner=()=>{throw Error('No owner data')}
 const missing=observe()
 assert.equal(missing.version,undefined)
 assert.equal(missing.status,'skipped')
})

test('independent risk exits stay visible with no invented control or cumulative return',async t=>{
 const {describe}=await import('./brief-bridge.mjs')
 const {ctx,store,now}=setup(t)
 const risk={signal:{symbol:'ETH',at:now,risk:true,ownRisk:true},at:now,controlAt:now,
  completed:now+5,status:'simulated',plan:{action:'target',weights:{},reason:'Risk limit'}}
 for(const patch of [{signal:{...risk.signal,at:now+8}},{controlAt:now+1},{signal:{...risk.signal,symbol:''}},
  {plan:{...risk.plan,at:now+6}},{plan:{...risk.plan,at:now-1}},{id:'evt_0'}]){
  store.put('intraday.json',{book:empty(),lastSignal:now,history:[{...risk,...patch}]})
  publish([ctx],store,{at:now+8,markets:[]})
  const report=store.get('results.json')
  assert.equal(report.rows[1].decisions,0)
  assert.equal(describe(report,now+8,now).current.length,0)
 }
 for(const weights of [null,'invalid',[],{ETH:-1},{ETH:101},{ETH:'1'},{'bad ticker':2}]){
  const invalid={...risk,plan:{...risk.plan,weights}}
  store.put('intraday.json',{book:empty(),lastSignal:now,history:[invalid]})
  publish([ctx],store,{at:now+8,markets:[]})
  const report=store.get('results.json')
  assert.equal(report.rows[1].decisions,0)
  assert.equal(describe(report,now+8,now).current.length,0)
 }
 store.put('intraday.json',{book:empty(),lastSignal:now,history:[risk]})
 publish([ctx],store,{at:now+8,markets:[]})
 const result=store.get('results.json'),row=result.rows[1]
 assert(!row.pending&&row.divergence)
 assert.equal(row.B.ai.usd,null)
 assert.equal(row.B.ai.tokens,null)
 assert(row.B.ai.missingMeter)
 assert.equal(row.delta,null)
 const entry=describe(result,now+8,now).current[0]
 assert(entry.independentRisk)
 assert.equal(entry.reason,'Risk limit')
 for(const observationOnly of [true,false]){
  const later={at:now+6,controlAt:now+6,completed:now+7,status:'skipped',signal:{symbol:'ETH',at:now+6,observationOnly}}
  store.put('intraday.json',{book:empty(),lastSignal:now+6,history:[risk,later]})
  publish([ctx],store,{at:now+8,markets:[]})
  const snap=store.get('results.json')
  const exits=since=>describe(snap,now+8,since).current.filter(x=>x.independentRisk)
  assert.equal(exits(now).length,1)
  assert.equal(exits(now)[0].reason,'Risk limit')
  assert.equal(exits(now)[0].pairedControl,undefined)
  assert.equal(exits(now+5).length,0)
  assert.equal(snap.rows[1].delta,null)
  publish([ctx],store,{at:now+8,markets:[{market:'crypto',quotes:{status:'stale'}}]})
  assert(!describe(store.get('results.json'),now+8,now).current.some(x=>x.independentRisk))
 }
 store.put('intraday.json',{book:empty(),lastSignal:now,history:[risk]})
 const staleBook=empty()
 staleBook.positions.ETH=1
 ctx.live.put('ledger.json',{book:staleBook,history:[]})
 publish([ctx],store,{at:now+8,markets:[]})
 const independent=store.get('results.json')
 assert.equal(independent.rows[1].delta,null)
 assert.equal(describe(independent,now+8,now).current[0].reason,'Risk limit')
 store.put('intraday.json',{book:staleBook,lastSignal:now,history:[risk]})
 publish([ctx],store,{at:now+8,markets:[]})
 assert.equal(describe(store.get('results.json'),now+8,now).current.length,0)
 const refused={...risk,status:'blocked',reason:'Rejected thesis',blocked:[{refused:true,reason:'drawdown'}],
  plan:{...risk.plan,reason:'Rejected thesis',invalidation:'Rejected reversal'}}
 store.put('intraday.json',{book:empty(),lastSignal:now,history:[refused]})
 publish([ctx],store,{at:now+8,markets:[]})
 const rejected=describe(store.get('results.json'),now+8,now).current[0]
 assert.equal(rejected.decision,'blocked')
 assert.equal(rejected.reason,'drawdown')
 assert.equal(rejected.reverse,undefined)
 assert(!JSON.stringify(rejected).includes('Rejected'))
 assert.equal(entry.pairedControl,undefined)
})

test('cumulative daily results stop on a corrected earlier control, not only the latest one',async t=>{
 const {ctx,store,src,now}=setup(t)
 const controls=[now,now+86400000].map(at=>({day:new Date(at).toISOString().slice(0,10),at,
  accounts:{[arm]:empty()},intents:{[arm]:{action:'hold'}}}))
 const history=controls.map(r=>({day:r.day,at:r.at+1,controlAt:r.at,control:r.accounts[arm],controlPlan:r.intents[arm],
  plan:{action:'hold'},review:true,book:empty()}))
 store.put('daily.json',{history,book:empty()})
 function row(){
  src.put('journal.json',{books:{[arm]:empty()},history:controls})
  publish([ctx],store,{at:now+86400020,markets:[]})
  return store.get('results.json').rows[0]
 }
 assert.equal(row().delta,0)
 for(const [a,b] of [[controls.slice(1),history.slice(1)],[controls.slice(0,1),history.slice(0,1)]]){
  const end=now+2*86400000
  const extra={...controls[1],at:end,day:new Date(end).toISOString().slice(0,10)}
  store.put('daily.json',{book:empty(),history:[...b,{...history[1],day:extra.day,at:end+1,controlAt:end}]})
  src.put('journal.json',{books:{[arm]:empty()},history:[...a,extra]})
  publish([ctx],store,{at:end+20,markets:[]})
  const incomplete=store.get('results.json').rows[0]
  assert.equal(incomplete.pending,true)
  assert.equal(incomplete.delta,null)
 }
 store.put('daily.json',{history,book:empty()})
 controls[0].accounts[arm].nav-=20
 const revised=row()
 assert(!revised.pending&&revised.divergence)
 assert.equal(revised.delta,null)
 assert.equal(revised.deltaNetAI,null)
 const {describe}=await import('./brief-bridge.mjs')
 assert.equal(describe({rows:[revised]},now+86400020,now).current.length,1)
 controls[1].accounts[arm].nav-=20
 assert(row().pending)
})

test('a rejected control is not presented as a successful proposal when its peer succeeded',async t=>{
 const {ctx,store,src,now,day}=setup(t)
 const hold={action:'hold',reason:'adaptive hold'}
 const intent={action:'target',weights:{ETH:5},reason:'rejected order'}
 for(const execution of [{attempts:[{blocked:'ceiling'}]},{trades:[{refused:true,reason:'stopped'}]}]){
  const control={...empty(),...execution}
  const row={day,at:now+1,review:true,plan:hold,controlAt:now,control,controlPlan:intent,book:empty()}
  store.put('daily.json',{history:[row],book:empty()})
  src.put('journal.json',{books:{[arm]:empty()},history:[{day,at:now,accounts:{[arm]:control},intents:{[arm]:intent}}]})
  publish([ctx],store,{at:now+2,markets:[]})
  const report=store.get('results.json').rows[0]
  assert.equal(report.pending,false)
  assert.equal(report.latest.reason,'adaptive hold')
  assert.equal(report.latest.old,undefined)
  assert.equal(report.latest.controlStatus,'blocked')
  const tomorrow=now+86400000,next=new Date(tomorrow).toISOString().slice(0,10)
  store.put('review_'+next+'.json',{status:'failed',day:next,started:tomorrow,failedAt:tomorrow+1})
  publish([ctx],store,{at:tomorrow+2,markets:[]})
  const failed=store.get('results.json').rows[0]
  assert.equal(failed.latest.day,next)
  assert.equal(failed.latest.controlStatus,undefined)
 }
})

test('A freeze and a control observation keep separate claims and receipts across restarts',t=>{
 const {ctx,store,now}=setup(t)
 for(const offset of [-1,0,1]){
  const s=store.get('intraday.json')
  s.risk={ownRisk:true,risk:true,symbol:'ETH',at:now}
  const control={at:now+offset,signal:{at:now+offset,symbol:'ETH',observationOnly:true}}
  const claimed=claim(ctx,s,nextEvent(ctx,s,control,now+2),now+2)
  assert.equal(claimed.status,'checking')
  assert.equal(claimed.id,'evt_risk_'+now)
  const resumed=structuredClone(s)
  const observation=claim(ctx,resumed,nextEvent(ctx,resumed,control,now+3),now+3)
  assert.equal(observation.status,'skipped')
  assert.notEqual(observation.id,claimed.id)
  assert.equal(nextEvent(ctx,resumed,control,now+4),undefined)
  delete resumed.lastRisk
  resumed.history[0].id='evt_'+now
  assert.equal(nextEvent(ctx,resumed,control,now+5),undefined)
  const behind=store.get('intraday.json')
  claim(ctx,behind,control,now+2)
  behind.risk=s.risk
  assert.equal(nextEvent(ctx,behind,control,now+3).signal.ownRisk,true)
 }
})
