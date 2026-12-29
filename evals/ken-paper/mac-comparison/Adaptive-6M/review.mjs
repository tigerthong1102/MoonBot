// Independent evidence during a break in the paired trial. Never replay or settle past decisions.
import assert from 'node:assert/strict'
import {historicalReader} from './historical-reader.mjs'
import {screenStocks,sessionAt,priorSession} from '../Paper-6M-runtime-806269f174/evals/ken-paper/equities.mjs'
import {folder,packet as headlines} from '../Briefing-6M/news.mjs'
import {readOnly,arm,mandate,evaluate} from './policy.mjs'
import {packet} from './events.mjs'
const day=86400000
const utc=ms=>new Date(ms).toISOString().slice(0,10)
const nextSession=last=>{
 for(let i=1;i<=8;i++){
  const tomorrow=sessionAt(Date.parse(last+'T16:00:00Z')+i*day)
  if(tomorrow.active)return tomorrow.day
 }
}
export function latestClose(now){
 const s=sessionAt(now)
 if(!s.ended)return priorSession(s.day)
 return sessionAt(now-20*60000).ended?s.day:priorSession(s.day)
}
export function stockReview(ctx,asOf,data,now){
 const next=nextSession(asOf)
 assert(next&&priorSession(next)===asOf)
 const {bars,calendar,actions}=data
 assert(bars.next_page_token===null&&actions.next_page_token===null)
 assert(calendar.at(-1)?.date===asOf)
 const org=mandate(ctx.seed)
 const facts=screenStocks(org,{history:[]},bars.bars,next)
 const companies=ctx.src.get('companies.json')
 const rows=org.watch.map(symbol=>{
  const f=facts[symbol],d=companies[symbol]
  return {symbol,returns:f.returns,spreadVsSPY63:f.returns[63]-facts.SPY.returns[63],controlTechnicalOnly:f.eligible,
   analyst:d?.analyst?.quality??null,objection:d?.review?.vote??null,reviewed:d?.date??null,
   verified:d?.valuation?.verified===true,approvedCeiling:d?.valuation?.ceiling??null,resolution:d?.owner?.resolution??null}
 })
 const news=headlines(readOnly(folder),now)
 return {asOf,observed:now,mode:'Research only. No approvals or settlement.',feed:'Alpaca IEX adjusted daily bars',
  reason:'Verify current reports, cash flows, downside value, liquidity and fresh in-session quotes before any increase. A technical pass alone cannot approve a purchase.',
  news:{status:news.status,asOf:news.asOf,items:news.items.length},rows}
}
export async function stockData(ctx,now,open=historicalReader){
 const asOf=latestClose(now)
 const symbols=[...ctx.seed.companies[arm].watch,'SPY'].join(',')
 const api=await open()
 try{
  const clock=await api.read('get_clock')
  const stamp=Date.parse(clock.timestamp)
  assert(Math.abs(Date.now()-stamp)<60000&&latestClose(stamp)===asOf)
  const since=utc(Date.parse(asOf)-235*day),end=utc(Date.parse(asOf)+day)
  const start=utc(Date.parse(asOf)-9*day)
  const sessions=await api.read('get_calendar',{start,end:asOf})
  const calendar=sessions.result??sessions
  const actions=await api.read('get_corporate_actions',{symbols,start,end:asOf,limit:1000})
  const bars=await api.read('get_stock_bars',{symbols,timeframe:'1Day',start:since+'T00:00:00Z',end:end+'T00:00:00Z',adjustment:'all',feed:'iex',limit:5000,currency:'USD',sort:'asc'})
  return stockReview(ctx,asOf,{bars,calendar,actions},Date.now())
 }finally{api.close()}
}
export function reviewKey(ctx,now){
 if(ctx.kind==='us'){
  const close=latestClose(now)
  if(close<ctx.seed.start||close>ctx.seed.end||!nextSession(close))return
  return 'screen-'+close+'.json'
 }
 if(new Date(now).getUTCHours()!==ctx.seed.companies[arm].hourUTC||new Date(now).getUTCMinutes()<35)return
 if(utc(now)>ctx.seed.end||utc(now)<ctx.seed.start)return
 return 'screen-'+utc(now)+'.json'
}
export async function checkMarket(ctx,now,key){
 const {store,kind}=ctx
 if(!key||key!==reviewKey(ctx,now)||store.has(key)||ctx.owner().paused)return
 let report
 if(kind==='us')report=await stockData(ctx,now)
 else{
  const state=store.get('intraday.json'),raw=await packet(ctx)
  const m=evaluate(ctx,raw,state.book,ctx.owner(),state.applied)
  assert(m.day===utc(now))
  report={asOf:m.day,observed:m.at,mode:'Research only. No approvals or settlement.',feed:m.venue,
   rows:Object.entries(m.facts).map(([symbol,f])=>({symbol,eligible:f.eligible,blocks:m.blocks[symbol],returns:f.returns,scenario:f.scenario,spreadBps:f.spreadBps}))}
 }
 if(ctx.owner().paused||store.has(key)||key!==reviewKey(ctx,Date.now()))return
 store.put(key,report)
 store.put('last-screen.json',{key,observed:report.observed,asOf:report.asOf})
}
