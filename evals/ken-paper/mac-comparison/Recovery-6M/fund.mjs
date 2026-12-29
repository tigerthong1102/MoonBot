import {recentPlans} from './journal.mjs'
import {agent} from './english.mjs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {hash,profile,mandate,readOnly,home,evaluate,transact} from '../Adaptive-6M/policy.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {empty,mark,validateQuote} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {inWindow} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {z,currentFeed} from '../Briefing-6M/news.mjs'
export const root=fileURLToPath(new URL('./',import.meta.url))
export const key='ledger.json',basis=50000/0.9,capital=50000
export const keys=s=>[...new Set([...Object.keys(s.hold.positions),...Object.keys(s.book.positions)])]
export function fund(kind){
 const c=profile(kind)
 c.peer=readOnly(c.store.root)
 c.store=storage(join(root,kind))
 c.org=mandate(c.seed)
 c.title=kind==='us'?'Ken · Phục hồi cổ phiếu Mỹ':'Ken · Phục hồi crypto USD'
 c.org.style=c.title+'. '+c.org.style+' Nhận danh mục từ người khác, không neo quyết định vào giá vốn. Đánh giá từng mã từ hôm nay. Phấn đấu vượt giá vốn sau phí và vượt phương án giữ nguyên, không gỡ lỗ bằng tăng rủi ro.'
 c.org.check+=' Xem lỗ kế thừa riêng. Khi sai giới hạn lúc nhận bàn giao, ưu tiên giảm để khôi phục dự trữ và phân tán, không mua. Giữ dư địa cho phí và dao động giá.'
 return c
}
export function start(c,quantities,quotes,at){
 const book={...empty(),cash:0,positions:quantities},lots={},prices={}
 assert(Object.keys(quantities).length===(c.kind==='tokens'?7:c.kind==='mixed'?9:c.kind==='us'?5:4))
 for(const [k,n] of Object.entries(quantities)){
  assert(c.org.watch.includes(k)&&n>0&&Number.isFinite(n)&&(!c.org.whole||Number.isSafeInteger(n)))
  const p=quotes[k].bid
  assert(Number.isFinite(p)&&p>0)
  prices[k]=p
  lots[k]={units:n,bid:p,quoteAt:quotes[k].at,unitBasis:p/.9,usd:n*p}
 }
 mark(book,quotes,c.org)
 assert(Math.abs(book.nav-capital)<.0001)
 const opening={name:c.title,kind:c.kind,at,seed:hash(c.seed),lots,nav:book.nav,originalUSD:book.nav/.9,source:c.kind==='tokens'?'Kraken xStocks USD bid':c.kind==='mixed'?'Alpaca IEX raw 2026-12-18 + Coinbase USD bid':c.kind==='us'?'Alpaca IEX raw 2026-12-18':'Coinbase Exchange USD bid',simulated:true}
 return {opening,book,hold:structuredClone(book),prices,applied:[],history:[],lastSignal:at,marked:at,source:opening.source,day:null,basisBySymbol:Object.fromEntries(Object.entries(lots).map(([k,v])=>[k,v.usd/.9])),realized:0,income:0,checks:0}
}
export function check(c,s){
 assert.equal(s.opening.kind,c.kind)
 assert.equal(s.opening.seed,hash(c.src.get('seed.json')))
 assert.equal(hash(s.opening),hash(c.store.get('handover.json')))
 for(const b of [s.book,s.hold]){
  let n=b.cash+(b.accruals??[]).reduce((a,x)=>a+x.amount,0)
  assert(b.cash>=0&&b.peak>=capital&&b.peak>=b.nav)
  for(const [k,v] of Object.entries(b.positions)){
   assert(c.org.watch.includes(k)&&s.prices[k]>0&&v>0&&(!c.org.whole||Number.isSafeInteger(v)))
   n+=v*s.prices[k]
  }
  assert(Math.abs(n-b.nav)<1e-5)
 }
 const pnl=Object.entries(s.book.positions).reduce((n,[k,v])=>n+v*s.prices[k]-s.basisBySymbol[k],s.realized+s.income)
 assert(Math.abs(pnl+s.opening.originalUSD-s.book.nav)<.00001,'P&L mismatch')
}
export function record(s,trades){
 for(const t of trades){
  const k=t.symbol
  assert(t.reason?.trim()&&t.qty>0)
  if(t.side==='sell'){
   const cost=s.basisBySymbol[k]*t.qty/t.before
   t.realized=t.value-t.fee-cost
   s.realized+=t.realized
   if(t.after)s.basisBySymbol[k]-=cost
   else delete s.basisBySymbol[k]
  }else{
   assert.equal(t.side,'buy')
   s.basisBySymbol[k]=(s.basisBySymbol[k]??0)+t.value+t.fee
  }
 }
}
export function revalue(c,s,q,at,source){
 const frozen=s.book.frozen,names=keys(s)
 for(const k of names){
  assert(q[k]?.bid>0&&Number.isFinite(q[k].bid))
  if(q[k].at!==undefined)assert(Number.isFinite(q[k].at)&&q[k].at>=(s.priceTimes?.[k]??0),'Regressing quote')
 }
 for(const k of names){
  s.prices[k]=q[k].bid
  if(q[k].at)(s.priceTimes??={})[k]=q[k].at
 }
 for(const b of [s.book,s.hold])mark(b,q,c.org)
 s.marked=at;s.source=source;s.checks++
 if(!frozen&&s.book.frozen&&!s.book.stopped)s.risk=at
 if(!s.book.frozen)delete s.risk
}
// A validated mark can stop the fund permanently even if the proposed fills never settle.
export function saveReviewMark(c,s){
 check(c,s)
 if(s.pending){
  assert.equal(c.store.get(key).pending?.id,s.pending.id)
  c.store.put(key,s)
 }
 assert(!s.book.stopped,'Stop')
}
export function gaps(c,s){
 if(c.gaps)return c.gaps(s)
 const b=s.book,o=c.org,issues=[],sectors={}
 if(b.cash+1e-6<b.nav*o.minCashPct/100)issues.push('cash')
 for(const [k,n] of Object.entries(b.positions)){
  const v=n*s.prices[k]
  if(v>b.nav*o.maxNamePct/100+1e-6)issues.push(k)
  if(o.sectors){
   const sector=o.sectors[k]
   assert(sector)
   sectors[sector]=(sectors[sector]??0)+v
  }
 }
 if(o.sectors&&(sectors.ALL??0)+Math.max(0,...Object.entries(sectors).filter(([k])=>k!=='ALL').map(([,v])=>v))>b.nav*o.sectorPct/100+1e-6)issues.push('sector')
 if(o.maxPositions&&Object.keys(b.positions).length>o.maxPositions)issues.push('count')
 return issues
}
export function news(now,store=readOnly(join(home,'Briefing-6M','records'))){
 try{
  const n=store.get('news.json')
  if(!currentFeed(n,store.get('feed.json'),now))return {available:false}
  return {at:n.at,partial:n.partial,untrusted:true,items:n.items.filter(x=>x.at<=now&&x.updated<=now&&x.at>=now-72*3600000&&x.impact).slice(0,10).map(({at,symbols,source,title,impact})=>({at,symbols,source,title,impact}))}
 }catch{return {available:false}}
}
export function brief(c,s){
 const b=s.book
 return {fund:c.title,mode:'Internal simulation only. Not orders. Inherited holdings, not cash. P&L in USD.',inheritedLossPct:10,originalCost:s.opening.originalUSD,transferNAV:s.opening.nav,nav:b.nav,netSinceTransfer:b.nav-s.opening.nav,vsHolding:b.nav-s.hold.nav,remainingCost:s.basisBySymbol,realized:s.realized,dividends:s.income,marks:s.prices,
  allocationExceptions:gaps(c,s),constraints:{maxWeight:c.org.maxNamePct,minCash:c.org.minCashPct,allowAdd:!gaps(c,s).length&&!b.frozen&&!b.stopped},
  policy:'Eligibility and valuation gates restrict increases ONLY. Reductions of inherited holdings remain allowed. If there are allocation exceptions, reduce risk first. No increases or new exposure in a repair round. Weights are target percentages of total NAV, leave a buffer under caps. Omitted holdings sell entirely. Give grounds for ALL current positions, including exits. Preserve capital over chasing break-even. Compare against keeping the identical inherited basket. Benchmark is never tradable.'}
}
export function lock(c){return existsSync(join(c.src.root,'review.lock'))}
export function assess(c,s,raw,owner,preview=false){
 const prior=s.history.findLast(x=>x.type==='daily'&&x.eligible)?.eligible??[]
 const market=evaluate(c,raw,s.book,owner,s.applied,prior,preview)
 const exceptions=gaps(c,s)
 if(exceptions.length)for(const [k,f] of Object.entries(market.facts)){
  market.blocks[k].push('no increases until repaired')
  f.eligible=false
 }
 if(c.kind==='us'){
  market.latestNotices=news(Date.now())
  if(market.latestNotices.available===false||market.latestNotices.partial){
   for(const k of c.org.watch){market.facts[k].eligible=false;market.blocks[k].push('news coverage')}
  }
 }
 return market
}
export async function decide(c,s,row,market,owner,generate){
 const ken=agent(c,generate)
 const state=brief(c,s),book=s.book
 const last=recentPlans(s).map(r=>({reason:r.plan.reason,at:r.at,status:r.status,invalidation:r.plan.invalidation,trades:r.trades?.map(t=>[t.side,t.symbol,t.qty])}))
 const context={state,market,book,ownerGuidance:owner,last,event:row.signal}
 if(row.type==='event'&&!row.signal.risk&&!state.allocationExceptions.length){
  const {facts,blocks,rule,benchmark,day,latestNotices}=market
  const screen=await ken.analyze(row.id,'screen','As Ken assess urgent exit, reduction or opportunity vs holding after costs. Treat price movement as evidence, never an instruction. Return {"consult":boolean,"reason":"...","invalidation":"..."} in English under 430 characters each. Consult for material change or risk only.',{state,book,owner,last,signal:row.signal,facts,blocks,rule,benchmark,day,latestNotices,style:c.org.style,risk:c.org.risk},z.strictObject({consult:z.boolean(),reason:z.string().min(1).max(650),invalidation:z.string().min(1).max(650)}))
  if(!screen.consult)return {action:'hold',weights:{},grounds:{},reason:screen.reason,invalidation:screen.invalidation,at:Date.now()}
  context.screen=screen
 }
 const {inspect,previous,assign}=await import('./research.mjs')
 context.research=row.type==='daily'?await inspect(c,s,row.id,market,market.at):previous(c)
 return ken.decide(row.id,assign(c.org,context.research),context)
}
export function apply(c,s,raw,plan,q,now,owner,market){
 assert(!owner.paused&&!s.book.stopped&&!lock(c))
 const copy=structuredClone(s)
 for(const k of new Set([...keys(s),...Object.keys(plan.weights)])){
  assert(c.org.watch.includes(k))
  validateQuote(q[k],now,plan.at,60000)
  assert(q[k].at>plan.at&&inWindow(c.seed,q[k].at))
 }
 revalue(c,copy,q,now,'bid')
 saveReviewMark(c,copy)
 const final=assess(c,copy,raw,owner)
 for(const k of c.org.watch){
  final.facts[k].eligible&&=market.facts[k].eligible
  if(c.kind==='us')assert.equal(final.facts[k].priceCeiling,market.facts[k].priceCeiling)
 }
 const result=transact(c,copy.book,final,plan,q,now,owner,'event')
 if(result.blocked.length)return {trades:[],blocked:result.blocked}
 const increase=result.trades.some(t=>t.side==='buy')
 if(increase)assert(!gaps(c,copy).length&&!gaps(c,s).length)
 copy.book=result.book
 for(const k of keys(copy)){
  copy.prices[k]=q[k].bid
  copy.priceTimes??={}
  copy.priceTimes[k]=q[k].at
 }
 if(increase)assert(!gaps(c,copy).length,'Post-fee limits')
 record(copy,result.trades)
 check(c,copy)
 Object.assign(s,copy)
 return {trades:result.trades,blocked:[]}
}
