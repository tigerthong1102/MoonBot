const finite=Number.isFinite
const round=x=>Number(x.toFixed(4))
export function alternatives(market,book,policy){
 const limit=book.nav*policy.minCashPct/100
 const deployable=Math.max(0,book.cash-limit)
 const fee=policy.feeBps/10000
 const rows=[]
 for(const [symbol,f] of Object.entries(market.facts)){
  if(f.eligible!==true||symbol===market.benchmark||!policy.watch.includes(symbol))continue
  const held=book.positions[symbol]??0
  const pct=policy.whole&&!f.mature?policy.firstPct:policy.maxNamePct
  const room=Math.max(0,book.nav*pct/100-held*f.bid)
  const start=f.ask*1.0005*(1+fee)
  if(!finite(start)||start<=0||!finite(room)||!finite(deployable))continue
  const budget=Math.min(book.nav*.02,room,deployable)
  const units=policy.whole?Math.floor(budget/start):Math.floor(budget/start*1e8)/1e8
  const exit=price=>units*(price*.9995*(1-fee)-start)
  const support=f.waves?.support,resistance=f.waves?.resistance
  const lower=finite(support)&&support>0&&support<f.bid?support:null
  const upper=finite(resistance)&&resistance>f.ask?resistance:null
  rows.push({symbol,illustrativeCostUSD:round(units*start),flatExitPnL:round(exit(f.bid)),
    priorLowPnL:lower===null?null:round(exit(lower)),priorHighPnL:upper===null?null:round(exit(upper)),
    breakEvenBid:round(start/(.9995*(1-fee))),ceiling:policy.whole?f.priceCeiling:undefined})
 }
 return {deployableUSD:round(deployable),cashFloorUSD:round(limit),rows}
}
export const instruction='Compare cash with the strongest eligible small position or a reduction. The illustration uses up to 2% of NAV at current quotes, before depth and portfolio-level checks. Use visibleDepth as time-stamped indicative capacity only. A fresh separate order book must confirm execution after a decision. Do not confuse missing future prices with a current investment veto. It is neither a target nor an execution promise. Compare flat-price cost and conditional dollar results, including the cost of waiting. A missing downside or upside is unknown, never zero or a guarantee. Earlier support above the bid is not downside protection. Do not extrapolate extreme endpoints or invent probabilities. Challenge prior holds with new evidence. Address the best eligible alternative even if a different asset triggered the review. Name a measurable reason to reverse. No trade quota. Do not relax any owner, liquidity, valuation, exposure or loss limit.'
export function revisit(history,market,book){
 if(Object.keys(book.positions).length||book.frozen||book.stopped)return false
 if(history.some(h=>h.panelRequested&&(!Number.isFinite(h.panelRequestedAt??h.completed??h.at)||
  market.at-(h.panelRequestedAt??h.completed??h.at)<86400000)))return false
 const recent=history.filter(h=>h.completed<=market.at&&market.at-h.completed<=86400000)
 if(recent.some(h=>h.plan?.shortTerm||h.trades?.length))return false
 const holds=recent.filter(h=>h.status==='hold'&&h.plan?.action==='hold'&&h.eligible?.length)
 if(holds.length<3)return false
 return Object.entries(market.facts).some(([name,f])=>f.eligible&&holds.slice(-3).every(h=>h.eligible.includes(name)))
}
export function readDepth(q,now){
 if(!q||!Number.isFinite(q.at)||q.at>now||now-q.at>60000||!(q.bid>0&&q.ask>=q.bid)||!Number.isFinite(q.ask))return
 const size=(levels,price,side)=>{
  if(!Array.isArray(levels)||levels[0]?.[0]!==price)return
  let usd=0,last=price
  for(const [p,n] of levels){
   if(!Number.isFinite(p*n)||!(p>0&&n>0)||side*(p-last)<0)return
   if(side*(p/price-1)>0.001)break
   usd+=p*n; last=p
  }
  return usd>0&&finite(usd)?round(usd):undefined
 }
 const bidUSD=size(q.bids,q.bid,-1),askUSD=size(q.asks,q.ask,1)
 if(!bidUSD||!askUSD)return
 return {at:q.at,bid:q.bid,ask:q.ask,bidUSD,askUSD,unit:'Visible USD within 10 bps of each best price. Indicative only. Refresh after the decision.'}
}
