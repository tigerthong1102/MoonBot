import assert from 'node:assert/strict'
import {arm,hash,mandate,evaluate,reason,transact,validPlan} from './policy.mjs'
import {dailyDecidedAt,decidedAt} from './continuity.mjs'
import {empty,mark} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
import {beforeSession,sessionAt,priorSession} from '../Paper-6M-runtime-806269f174/evals/ken-paper/equities.mjs'
import {inWindow,utc} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
export const firstDay=k=>k==='crypto'?'2026-12-20':'2026-12-21'
export function init(ctx,now){
 const {src,seed,store,live,kind}=ctx
 const key='start.json'
 if(store.has(key)){
  assert.equal(store.get(key).seed,hash(seed),'Control mandate changed')
  assert(store.has('daily.json')&&store.has('intraday.json'),'Missing comparison ledger')
  return
 }
 const daily=src.has('journal.json')?src.get('journal.json').books[arm]:empty()
 const intraday=live.get('ledger.json')
 for(const b of [daily,intraday.book])assert(b.cash===50000&&b.nav===50000&&!Object.keys(b.positions).length&&!b.stopped&&!b.frozen)
 assert(!store.has('daily.json')&&!store.has('intraday.json')&&!store.has('meter.ndjson'))
 store.put('daily.json',{book:empty(),history:[],applied:[]})
 store.put('intraday.json',{book:empty(),history:[],applied:[],lastSignal:now,marked:now})
 store.put(key,{at:now,arm,seed:hash(seed),capital:50000,firstDay:firstDay(kind),controlEvent:intraday.history.at(-1)?.id??null,mode:'simulation-only',org:mandate(seed)})
}
export function verifyNext(ctx,prev,day){
 const us=ctx.kind==='us',last=prev.history.at(-1)
 if(last){
  if(us)assert(last.closed&&last.day===priorSession(day),'Missing market close or session')
  else assert.equal(Date.parse(day)-Date.parse(last.day),86400000,'Missing UTC day')
 }else assert.equal(firstDay(ctx.kind),day,'Missing initial day')
}
export function openBook(ctx,prev,day){
 if(ctx.kind==='crypto')return {book:structuredClone(prev.book),applied:[]}
 const input=ctx.src.get(day+'_input.json')
 assert(input.day===day&&input.marketOpen===true&&input.adjustment==='all'&&input.feed==='iex')
 const b=beforeSession({history:prev.history,books:{shadow:prev.book},applied:prev.applied},day,input.actions)
 return {book:b.books.shadow,applied:b.applied??[]}
}
const freshKey=day=>'review_'+day+'.json'
const pricesKey=day=>day+'_book.json'
const researchKey=day=>day+'_research.json'
export function summaryLast(rows,now=Date.now()){
 return rows.filter(r=>dailyDecidedAt(r,now)||decidedAt(r,now))
  .slice(-2).map(({day,plan,reason,trades,blocked})=>({day,reason:plan.reason??reason,invalidation:plan.invalidation,trades,blocked}))
}
export async function startReview(ctx,now,decide=reason){
 const {src,store,seed,kind}=ctx,day=utc(now),key=freshKey(day)
 if(!inWindow(seed,now)||!src.has(researchKey(day))||store.has(key)||src.has(pricesKey(day)))return false
 const raw=src.get(researchKey(day))
 assert(raw.day===day&&raw.at<=now&&now-raw.at<120000&&raw.at>=store.get('start.json').at,'Missing or stale shared research')
 const prev=store.get('daily.json')
 verifyNext(ctx,prev,day)
 const {book,applied}=openBook(ctx,prev,day),owner=ctx.owner()
 mark(book,raw.facts,mandate(seed))
 const prior=prev.history.findLast(x=>x.review)?.eligible??[]
 const market=evaluate(ctx,raw,book,owner,applied,prior)
 const item={day,started:now,inputHash:hash(raw),prevHash:hash(prev),owner,book,applied,prior,market,status:'thinking'}
 if(kind==='us')item.newsHash=hash(market.newsReview)
 store.put(key,item)
 const review=kind==='crypto'||raw.review
 try{
  const plan=review&&!book.stopped?await decide(ctx,day,market,book,owner,summaryLast(prev.history,now)):
   {action:'hold',at:Date.now(),weights:{},grounds:{},reason:book.stopped?'Capital stop.':'Between scheduled control reviews.'}
  assert(validPlan(plan),'Conflicting plan and action')
  assert(plan.at>=now&&plan.at>=market.at)
  store.put(key,{...item,review,plan,status:'ready'})
 }catch(e){
  store.put(key,{...item,status:'failed',failedAt:Date.now()})
  throw e
 }
 return true
}
function closePair(ctx,s,row,now){
 const last=s.history.at(-1),day=row.day
 if(!row.closed||last?.closed||last?.day!==day)return false
 const ses=sessionAt(now)
 assert(ses.ended&&ses.day===day&&row.closed<=now)
 const raw=ctx.src.get(day+'_close.json')
 assert(raw.day===day&&raw.feed==='iex'&&raw.adjustment==='raw')
 const marks={}
 for(const k of Object.keys(s.book.positions)){
  const bar=raw.bars[k]
  assert(bar?.c>0&&Number.isFinite(bar.c)&&sessionAt(Date.parse(bar.t)).day===day)
  marks[k]={bid:bar.c}
 }
 mark(s.book,marks,mandate(ctx.seed))
 Object.assign(last,{closed:now,book:structuredClone(s.book),control:row.accounts[arm],closeHash:hash(raw)})
 ctx.store.put('daily.json',s)
 return true
}
export function settleReview(ctx,now){
 const {src,seed,store,kind}=ctx
 if(!src.has('journal.json'))return false
 const row=src.get('journal.json').history.at(-1)
 if(!row||row.day<firstDay(kind))return false
 const {day}=row,s=store.get('daily.json')
 if(s.history.at(-1)?.day===day)return kind==='us'?closePair(ctx,s,row,now):false
 const key=freshKey(day)
 if(!store.has(key)||store.get(key).status!=='ready')return false
 const {inputHash,prevHash,owner,book,applied,prior,market,review,plan,newsHash}=store.get(key)
 assert.equal(hash(s),prevHash)
 assert.equal(hash(src.get(researchKey(day))),inputHash)
 assert(row.at<=now&&row.at>=plan.at&&row.at>=row.intents[arm].at&&inWindow(seed,row.at),'No paired decision window')
 assert.deepEqual(ctx.owner(),owner)
 // A later feed refresh belongs to the next review. Recheck all other inputs.
 if(kind==='us'&&newsHash!==undefined)assert.equal(hash(market.newsReview),newsHash,'Reviewed news changed')
 const check=evaluate(ctx,src.get(researchKey(day)),book,owner,applied,prior,false,market.newsReview)
 assert.deepEqual(JSON.parse(JSON.stringify(check)),market,'Approval changed')
 const quotes=src.get(pricesKey(day))
 for(const q of Object.values(quotes))assert(q.at>=row.intents[arm].at&&q.at<=row.at)
 if(row.limits)assert(row.limits.version===owner.version&&row.limits.paused===owner.paused&&
  hash([...row.limits.avoid].sort())===hash([...owner.avoid].sort()),'Control restrictions changed')
 const result=transact(ctx,book,market,plan,quotes,now,owner,'daily')
 const eligible=Object.keys(market.facts).filter(k=>market.facts[k].eligible)
 s.book=result.book
 s.applied=applied
 s.history.push({day,at:now,review,eligible,plan,inputHash,quotesHash:hash(quotes),controlAt:row.at,control:row.accounts[arm],controlPlan:row.intents[arm],benchmark:row.accounts.benchmark?.nav,...result})
 store.put('daily.json',s)
 return true
}
