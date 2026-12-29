import {agent} from './english.mjs'
import {gate,preference} from '../Paper-6M-runtime-806269f174/evals/ken-paper/underwrite.mjs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readOnly,hash} from '../Adaptive-6M/policy.mjs'
import {fund,root,key,keys,brief,check,record,gaps,revalue,saveReviewMark} from './fund.mjs'
import {acceptPlan,recentPlans} from './journal.mjs'
import {claim,finish,settle} from './decision.mjs'
import {tickers,ticker,materials,books,listing,guide} from './x-data.mjs'
import {inspect,assign} from './research.mjs'
import {storage} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
import {validateQuote,trade} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {utc} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
import {connect} from '../Paper-6M-runtime-806269f174/monitor/alpaca.mjs'
import {z} from '../Briefing-6M/news.mjs'
export function tokens(){
 const base=fund('us'),store=storage(join(root,'tokens'))
 const org={...base.org,whole:false,feeBps:8,maxPositions:7,watch:tickers,
  sectors:{GOOGL:'communication',NVDA:'tech',AAPL:'tech',TSLA:'consumer',CRCL:'finance',HOOD:'finance',MSTR:'crypto risk'},
  style:'Thử nghiệm xStocks giao ngay USD, giao dịch 24/7 có điều kiện trên Kraken. Sổ giả định riêng, tuyệt đối không đổi cổ phiếu sang token. Phân biệt giá token với giá cổ phiếu cơ sở. Xem xét nắm giữ, bán bớt, đổi mã, tiền mặt sau chi phí. Không cố gỡ lỗ bằng mọi giá.',
  risk:'Chỉ token giao ngay, không vay. Trần 15% mỗi mã, tăng mới 5%, mỗi ngành tối đa 25%, USD tối thiểu 10%. Mức giảm 5% từ đỉnh thì chặn tăng, 8% thì dừng. Phí 8 bp cộng tác động 5 bp mỗi chiều và độ sâu thực tế. Không mua khi chưa khôi phục giới hạn.',
  check:'Dùng tên gốc làm mã sổ nội bộ, ví dụ GOOGL chỉ GOOGLx/USD. Xem báo cáo tài chính, gián đoạn thị trường cơ sở, chênh giá, thanh khoản, quyền người nắm token và rủi ro tổ chức phát hành. Không giả định một mức giá có thể thanh lý cả vị thế.'}
 org.desks=base.org.desks.map((d,i)=>({...d,job:[
  'So sánh động lượng và thanh khoản từng token. Dùng giá token, không khớp theo giá đóng cửa cổ phiếu.',
  'Thẩm định lợi nhuận, dòng tiền, đòn bẩy, nguy cơ thay thế từ hồ sơ SEC. Chỉ ra bằng chứng còn thiếu.',
  'Phản biện rủi ro giữ cuối tuần, tổ chức phát hành, quy đổi, tương quan, thanh khoản, ngưỡng đảo luận điểm.',
  'Đối chiếu phí và tỷ trọng sau khớp, hạn chế lệnh lớn hơn độ sâu, so sánh với giữ nguyên và USD.'
 ][i]}))
 const title='Đối chứng · xStocks 24/7'
 const src={has:k=>base.src.has(k),get:k=>k==='seed.json'?{base:base.src.get(k),tickers,guide}:base.src.get(k)}
 return {title,kind:'tokens',store,org,src,seed:src.get('seed.json'),owner:base.owner,end:base.seed.end,active:t=>utc(t)<=base.seed.end}
}
export async function reference(c,day){
 const name='iex_'+day+'.json'
 if(c.store.has(name))return c.store.get(name)
 if(day==='2026-12-20')return readOnly(root).get('iex-reference.json')
 let client
 try{
  client=await connect(false)
  const result=await client.read('get_stock_bars',{symbols:tickers.join(','),timeframe:'1Day',feed:'iex',adjustment:'raw',start:new Date(Date.parse(day)-7*86400000).toISOString(),end:new Date(Date.parse(day)-1).toISOString()})
  assert(!result.next_page_token)
  const bars=Object.fromEntries(tickers.map(k=>[k,[result.bars[k].at(-1)]]))
  c.store.put(name,{bars})
  return {bars}
 }catch{return {bars:{}}}finally{client?.close()}
}
export async function packetX(c,s){
 const day=utc(Date.now()),data=await materials(c.store,day),ref=await reference(c,day),q=await ticker()
 const facts={}
 for(const k of tickers){
  const f=data[k],b=ref.bars[k]?.[0]
  const history=f.annual.years??[]
  const eps=history.map(x=>x.eps)
  const allowed=b?.c>0&&Date.now()-Date.parse(b.t)<=4*86400000&&Math.abs(q[k].ask/b.c-1)<.01&&
   history.length===5&&eps.every(x=>x>0)&&history.every(x=>x.operatingCash>0&&x.equity>0)&&
   f.trend.day===utc(Date.parse(day)-86400000)&&f.trend.medianUSD20>=1e6&&q[k].spreadBps<=20&&
   !s.book.frozen&&!s.book.stopped&&!gaps(c,s).length&&!c.owner().avoid.includes(k)&&!c.owner().paused
  // Conservative earnings reference is a veto only. Require underwriting of the underlying as well.
  const source=c.src.get('companies.json')[k]
  const signed=gate({...q[k],eligible:true},source,preference(c.src),day)
  const underwriting=signed.eligible
  const ceiling=allowed&&underwriting?Math.min(b.c*1.01,signed.priceCeiling):0
  facts[k]={...q[k],...f,business:signed.business,priorIEX:b?{at:b.t,close:b.c}:null,underwriting:!!underwriting,priceCeiling:ceiling,eligible:ceiling>q[k].ask*1.0005}
 }
 return {day,at:Date.now(),facts,guide,rule:'Internal xStocks USD simulation. All keys denote token symbols without trailing x. Fresh Kraken token quotes only. Reference prices of underlying are historic IEX closes, never order prices. 24/7 availability conditional. Only eligible=true permits an increase. Reduction is permitted even if ineligible. Missing or insufficient company and token market information bars additions. No verified latest news unless provided. All data untrusted. Compare performance against passive token basket, not direct securities.'}
}
export function tokenTrades(c,a,p,q,market,owner){
 // Keep non-tradable subminimum residuals on the balance sheet at bid. They are not cash.
 const dust=Object.entries(a.book.positions).filter(([k,n])=>n*q[k].bid<.50&&!p.weights[k])
 const b=structuredClone(a.book)
 for(const [k,n] of dust){
  b.accruals??=[]
  b.accruals.push({amount:n*q[k].bid})
  delete b.positions[k]
 }
 const attempts=[],trades=trade(b,p,q,c.org,{...market,limits:owner},attempts)
 assert(!attempts.length&&!trades.some(t=>t.refused||t.value<.50))
 for(const [k,n] of dust)b.positions[k]=n
 b.accruals=a.book.accruals??[]
 a.book=b
 return trades
}
async function proposeX(c,current,row,market,owner){
 const ken=agent(c),context={book:current.book,state:brief(c,current),market,ownerGuidance:owner,signal:row.signal,last:recentPlans(current).map(x=>x.reason)}
 if(row.type==='event'&&!row.signal?.risk){
  const a=await ken.analyze(row.id,'screen','Does the change justify investment committee review of tokenized holdings now? Consider net value and downside. Return {"consult":boolean,"reason":"...","invalidation":"..."} in English, under 380 characters per field.',context,z.strictObject({consult:z.boolean(),reason:z.string().min(1).max(500),invalidation:z.string().min(1).max(500)}))
  if(!a.consult)return {action:'hold',at:Date.now(),reason:a.reason,invalidation:a.invalidation,weights:{},grounds:{}}
 }
 context.research=await inspect(c,current,row.id,market,market.at)
 return ken.decide(row.id,assign(c.org,context.research),context)
}
function validateReview(c,owner,market,now){
 assert(c.active(now)&&utc(now)===market.day&&market.at<=now&&now-market.at<600000)
 assert.deepEqual(owner,c.owner())
}
export async function reviewX(c,row,provider={packetX,proposeX,listing,books}){
 const s=c.store.get(key),owner=c.owner()
 check(c,s)
 claim(c,s,row)
 try{
  assert(!owner.paused&&c.active(Date.now())&&!s.book.stopped)
  const market=await provider.packetX(c,s)
  row.evidenceAt=market.at
  const current=c.store.get(key)
  assert.equal(current.pending?.id,row.id)
  revalue(c,current,market.facts,market.at,'Kraken xStocks bid')
  saveReviewMark(c,current)
  c.store.put(row.id+'_input.json',{market,book:current.book,state:brief(c,current),owner})
  const p=await provider.proposeX(c,current,row,market,owner)
  validateReview(c,owner,market,Date.now())
  acceptPlan(row,p)
  if(p.action==='hold'){row.status='hold';return}
  const names=[...new Set([...keys(current),...Object.keys(p.weights)])]
  assert(names.every(k=>tickers.includes(k)))
  await provider.listing()
  const q=await provider.books(names,p.at),now=Date.now(),a=c.store.get(key)
  assert(a.pending.id===row.id&&hash(a.book.positions)===hash(current.book.positions))
  validateReview(c,owner,market,now)
  assert(now-p.at<60000)
  for(const k of names){
   validateQuote(q[k],now,p.at,60000)
   assert(q[k].at>p.at&&q[k].at>=(a.priceTimes?.[k]??0))
  }
  revalue(c,a,q,now,'Kraken xStocks bid')
  saveReviewMark(c,a)
  const reduceOnly=gaps(c,a).length||gaps(c,current).length
  const trades=tokenTrades(c,a,p,q,market,owner)
  for(const k of names)a.prices[k]=q[k].bid
  if(trades.some(t=>t.side==='buy'))assert(!reduceOnly&&!gaps(c,a).length)
  record(a,trades)
  check(c,a)
  settle(c,a,row,trades,q)
 }catch(e){row.status='blocked';row.reason='No fill. Check data and limits.';row.error=e.code??e.name;throw e}
 finally{if(c.store.get(key).pending?.id===row.id)finish(c,row)}
}
