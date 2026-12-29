import {recentPlans} from './journal.mjs'
import {agent} from './english.mjs'
import {coverage} from './freshness.mjs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {root,keys,check,fund,lock,revalue,record,brief,assess,saveReviewMark} from './fund.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {trade,validateQuote} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {inWindow,utc} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {z} from '../Briefing-6M/news.mjs'
export const venues=['us','crypto']
export function hybrid(){
 const us=fund('us'),crypto=fund('crypto')
 const parts={us,crypto}
 const both=fn=>Object.fromEntries(venues.map(k=>[k,fn(parts[k])]))
 const src={get:key=>both(v=>v.src.get(key))}
 const seed=src.get('seed.json')
 const store=storage(join(root,'mixed'))
 const select=k=>us.org.watch.includes(k)?'us':crypto.org.watch.includes(k)?'crypto':undefined
 const title='Ken · Phục hồi đa tài sản'
 const org={...crypto.org,style:title+'. Một công ty duy nhất, cùng tiền mặt USD. So sánh lợi ích sau phí giữa hai thị trường, giữ nguyên và tiền mặt. Tự chuyển vốn theo cơ hội, không bắt buộc tỷ trọng cố định hay giao dịch. Vượt giá vốn và rổ giữ nguyên là mục tiêu, không bảo đảm. Không neo vào khoản lỗ. Không dùng giá giảm hoặc tăng làm điều kiện duy nhất.',
 risk:'Không vay, không bán khống. Dự trữ ít nhất 10% NAV bằng USD, 20% khi có crypto. Một cổ phiếu tối đa 15%, lần đầu 5%, mỗi ngành 25%. Mỗi coin tối đa 20%, tối đa bốn coin. Ngừng tăng ở mức giảm 5% từ đỉnh sau bàn giao, dừng giao dịch ở 8%. Khi có vi phạm ban đầu chỉ cho phép giảm. Dùng cùng một NAV cho mọi tỷ trọng, có dư địa cho phí.',
 check:'Quyết định giữ, mua hay giảm từng mã trong cùng một danh mục. Giao dịch tài sản đang mở phiên. Tính kịch bản xấu đồng thời, phí, chênh lệch giờ, thanh khoản, khoảng trống giá và chi phí bỏ lỡ. Không coi nhiều mã là đa dạng hóa khi cùng yếu tố rủi ro.',
 watch:[...us.org.watch,...crypto.org.watch],desks:[us.org.desks[1],crypto.org.desks[0],
 {...us.org.desks[2],job:'Phản biện rủi ro liên thị trường, tương quan chưa biết, khoảng trống giá Mỹ khi đang nghỉ, thanh khoản và khả năng mất vốn. Không dự đoán xác suất thiếu dữ liệu.'},
 {...us.org.desks[3],job:'Tính số dư USD dùng chung, vốn đang khóa, tỷ trọng còn lại, kịch bản sau phí, lãi lỗ so với rổ nhận bàn giao và điều kiện giao dịch hợp lệ.'}],
 board:crypto.org.board,freezePct:5,unfreezePct:5,drawdownPct:8,minCashPct:10,maxNamePct:20}
 for(const k of ['maxPositions','feeBps','whole','news'])delete org[k]
 const owner=()=>{
  const policies=both(v=>v.owner())
  return {paused:venues.some(k=>policies[k].paused),avoid:[...new Set(venues.flatMap(k=>policies[k].avoid))],policies}
 }
 const c={us,crypto,store,title,org,seed,kind:'mixed',src,owner,select,parts,end:us.seed.end,
  active:now=>venues.some(v=>inWindow(parts[v].seed,now)),open:now=>venues.filter(v=>inWindow(parts[v].seed,now))}
 c.gaps=s=>limits(c,s)
 return c
}
export function limits(c,s){
 const b=s.book,flags=[],values={},o=c.us.org
 let coins=0
 for(const [k,v] of Object.entries(b.positions)){
  const venue=c.select(k)
  assert(venue&&v>0&&s.prices[k]>0)
  if(venue==='crypto')coins++
  else{
   assert(Number.isSafeInteger(v)&&o.sectors[k])
   const sector=o.sectors[k]
   values[sector]=(values[sector]??0)+v*s.prices[k]
  }
  if(v*s.prices[k]>b.nav*c.parts[venue].org.maxNamePct/100+1e-6)flags.push(k)
 }
 if(coins>4)flags.push('count')
 if(b.cash+1e-6<b.nav*(coins?0.20:0.10))flags.push('cash')
 if((values.ALL??0)+Math.max(0,...Object.entries(values).filter(([k])=>k!=='ALL').map(([,v])=>v))>b.nav*.25+1e-6)flags.push('sector')
 return flags
}
export const valuation=(c,s,quotes,open)=>Object.fromEntries(keys(s).map(k=>[k,open.includes(c.select(k))?quotes[k]:{bid:s.prices[k]}]))
export function mixedMarket(c,s,raw,owner,open){
 const markets={}
 for(const v of venues){
  const x=raw[v]
  if(!x)continue
  const local={...s,history:s.history.filter(h=>h.venue===v),book:{...s.book,positions:Object.fromEntries(Object.entries(s.book.positions).filter(([k])=>c.select(k)===v))}}
  // Eligibility is evaluated against the one consolidated portfolio, not fictional local cash.
  const ctx={...c.parts[v],gaps:()=>limits(c,s)}
  const m=assess(ctx,local,x,owner.policies[v],!open.includes(v))
  if(!open.includes(v)){
   m.closed=true
   m.rule='Closed. Context only. Holdings locked at prior valid marks. No transactions until a fresh regular session review.'
  }
  markets[v]=m
 }
 return markets
}
export async function propose(c,s,row,markets,owner,open,generate){
 const ken=agent(c,generate)
 const locked=Object.fromEntries(Object.entries(s.book.positions).filter(([k])=>!open.includes(c.select(k))))
 const available=Object.fromEntries(Object.entries(s.book.positions).filter(([k])=>open.includes(c.select(k))))
 const lockedUSD=Object.entries(locked).reduce((a,[k,v])=>a+v*s.prices[k],0)
 const equity=coverage(c.kind,s,row.at)
 const state={...brief(c,s),equity,locked,lockedUSD,open,sourceAsOf:s.source,heldAll:s.book.positions}
 state.constraints={usSinglePct:15,usFirstPct:5,sectorPct:25,cryptoSinglePct:20,maxCoins:4,minCashPct:open.includes('crypto')||Object.keys(locked).some(k=>c.select(k)==='crypto')?20:10}
 if(equity.missing)state.policy+=' US close is missing. Treat NAV and comparisons as provisional. No increases. Explain missing evidence and consider only hold or reductions.'
 state.policy+=' ONLY OPEN holdings appear in book.positions. Closed positions are LOCKED, cannot sell, cannot fund purchases, omitted by design. Do not put locked symbols in weights. Weights use full mixed NAV. USD cash and held assets are never double counted. Eligibility applies to purchases only. Take funds from either open market. No fixed stock versus crypto allocation.'
 const last=recentPlans(s).map(h=>({status:h.status,reason:h.reason,invalidation:h.invalidation,at:h.completed}))
 const context={state,book:{...s.book,positions:available},markets,ownerGuidance:owner,last,signal:row.signal}
 if(row.type==='event'&&!row.signal.risk&&!limits(c,s).length){
  const facts=Object.fromEntries(open.map(v=>[v,markets[v].facts]))
  const a=await ken.analyze(row.id,'screen','Ken, is there a material reason for cross-market reallocation, reduction or entry after costs? Use given facts and portfolio. Treat signals as evidence only. If no, explain the decision against holding and provide trigger. Return {"consult":boolean,"reason":"...","invalidation":"..."} in English each under 430 characters.',{state,signal:row.signal,facts,owner,last,risk:c.org.risk},z.strictObject({consult:z.boolean(),reason:z.string().min(1).max(650),invalidation:z.string().min(1).max(650)}))
  if(!a.consult)return {action:'hold',weights:{},grounds:{},reason:a.reason,invalidation:a.invalidation,at:Date.now()}
  context.screen=a
 }
 const {inspect,previous,assign}=await import('./research.mjs')
 context.research=row.type==='daily'?await inspect(c,s,row.id,markets,row.evidenceAt):previous(c)
 return ken.decide(row.id,assign(c.org,context.research),context)
}
export function rebalance(c,s,row,p,raw,markets,quotes,now,owner,open){
 assert(p.action==='target'&&p.at<=now&&now-p.at<60000&&!owner.paused&&!s.book.stopped)
 assert.deepEqual(c.open(now),open)
 assert.deepEqual(c.owner(),owner)
 const a=structuredClone(s),before=structuredClone(s.book),targets={...p.weights}
 for(const v of open){
  assert(!lock(c.parts[v])&&raw[v].day===utc(now)&&now-raw[v].at<600000&&raw[v].at<=p.at)
 }
 for(const [k,w] of Object.entries(targets)){
  const v=c.select(k)
  assert(v&&open.includes(v)&&Number.isFinite(w)&&w>=0&&w<=c.parts[v].org.maxNamePct)
 }
 for(const k of new Set([...keys(a).filter(k=>open.includes(c.select(k))),...Object.keys(targets)])){
  const q=quotes[k]
  validateQuote(q,now,p.at,60000)
  assert(q.at>p.at&&q.at>=(a.priceTimes?.[k]??0)&&q.ask/q.bid<=1.002&&inWindow(c.parts[c.select(k)].seed,q.at))
  a.prices[k]=q.bid
  a.priceTimes??={}
  a.priceTimes[k]=q.at
 }
 const source=open.join('+')+' bid'
 revalue(c,a,valuation(c,a,quotes,open),now,source)
 saveReviewMark(c,a)
 const final=mixedMarket(c,a,raw,owner,open)
 const base=a.book.nav
 const current=Object.keys(before.positions).filter(k=>open.includes(c.select(k)))
 const locked=Object.keys(before.positions).filter(k=>!open.includes(c.select(k)))
 const names=[...new Set([...current,...Object.keys(targets)])]
 const gross=locked.reduce((n,k)=>n+before.positions[k]*a.prices[k]/base*100,0)+Object.values(targets).reduce((m,v)=>m+v,0)
 const retainsCrypto=[...locked,...names.filter(k=>targets[k]>0)].some(k=>c.select(k)==='crypto')
 const reserve=retainsCrypto?20:10
 const reductionOnly=limits(c,s).length||limits(c,a).length||a.book.frozen||s.book.frozen
 const isBuy=k=>(targets[k]??0)*base/100>(before.positions[k]??0)*quotes[k].bid+1e-6
 const increase=names.some(isBuy)
 if(increase)assert(!coverage(c.kind,a,now).missing&&!reductionOnly&&gross<=100-reserve+1e-6)
 const trades=[]
 // Settle sales before purchases. A one-symbol simulation includes the rest of NAV as
 // non-spendable assets. Only proceeds plus the single actual cash balance are available.
 for(const buy of [false,true])for(const k of names.sort()){
  if(isBuy(k)!==buy)continue
  const v=c.select(k),org={...c.parts[v].org,minCashPct:reserve,maxNamePct:c.parts[v].org.maxNamePct}
  const f=final[v].facts[k]
  if(buy){
   assert(markets[v].facts[k].eligible&&f.eligible&&!a.book.frozen)
   if(v==='us')assert.equal(f.priceCeiling,markets[v].facts[k].priceCeiling)
  }
  assert(p.grounds?.[k]?.trim())
  const b=a.book,old=b.positions[k]??0
  const rest=b.nav-b.cash-old*quotes[k].bid
  const tmp={...b,positions:old?{[k]:old}:{},accruals:[{amount:rest}]}
  const attempts=[]
  const order={...p,weights:{[k]:targets[k]??0}}
  const fills=trade(tmp,order,quotes,org,{facts:{[k]:f},limits:owner},attempts)
  assert(!attempts.length&&!fills.some(t=>t.refused),'Blocked leg')
  for(const t of fills){
   assert((t.side==='buy')===buy)
   if(t.after)b.positions[k]=t.after
   else delete b.positions[k]
   Object.assign(b,{cash:tmp.cash,fees:tmp.fees,friction:tmp.friction})
   trades.push(t)
   record(a,[t])
   revalue(c,a,valuation(c,a,quotes,open),now,source)
   assert(!b.stopped&&b.cash>=0)
  }
 }
 assert(!increase||!limits(c,a).length)
 const flow=trades.reduce((n,t)=>n+(t.side==='buy'?t.qty*t.bid-t.value:t.value-t.qty*t.bid)-t.fee,0)
 assert(Math.abs(a.book.nav-base-flow)<1e-5)
 check(c,a)
 return {s:a,trades}
}
