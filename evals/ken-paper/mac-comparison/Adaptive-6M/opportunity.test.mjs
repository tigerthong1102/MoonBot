import test from 'node:test'
import assert from 'node:assert/strict'
import {readDepth,revisit,alternatives} from './opportunity.mjs'
import {profile,reason,mandate} from './policy.mjs'
import {empty} from '../Paper-6M-runtime-806269f174/evals/ken-paper/portfolio.mjs'
const t=Date.parse('2026-12-29T03:00Z'),book=empty()
const market={at:t,facts:{ETH:{ask:100,bid:99.99,eligible:true,waves:{support:101,resistance:120}}},benchmark:'BTC'}
test('stale, crossed and reversed depth are unusable; only ten basis points count',()=>{
 const q={bid:99.99,ask:100,at:t,bids:[[99.99,3],[98,99]],asks:[[100,5],[100.05,1],[102,100]]}
 assert.equal(readDepth(q,t).askUSD,600.05)
 assert.equal(readDepth(q,t).bidUSD,299.97)
 for(const a of [{bid:101},{at:t-60001},{at:t+1},{asks:[[100,2],[99,30]]},{asks:[]},{asks:[[100,-1]]}])assert.equal(readDepth({...q,...a},t),undefined)
})
test('unknown downside never becomes upside and reserve cannot be spent',()=>{
 const o=mandate(profile('crypto').seed)
 const v=alternatives(market,book,o).rows[0]
 assert.equal(v.priorLowPnL,null);assert(v.priorHighPnL>0&&v.flatExitPnL<0&&v.breakEvenBid>100)
 assert.equal(alternatives(market,{...book,cash:0},o).rows[0].illustrativeCostUSD,0)
})
test('independent challenge after repeated eligible holds is bounded and never forced to trade',()=>{
 const h=[1,2,3].map(i=>({completed:t-i*300000,status:'hold',plan:{action:'hold'},eligible:['ETH']}))
 assert(revisit(h,market,book))
 for(const histories of [h.slice(1),[...h,{completed:t-1,panelRequested:true}],h.map(x=>({...x,status:'blocked'})),h.map(x=>({...x,completed:t-86400001}))])assert(!revisit(histories,market,book))
 assert(!revisit(h,market,{...book,frozen:true}))
 assert(!revisit(h,market,{...book,positions:{ETH:1}}))
})
test('cash-only exclusion explains the blocker without calling a model; a risk stop is distinct',async()=>{
 const c={...profile('crypto'),src:{get:()=>({limits:'test'})}},m={...market,facts:{ETH:{...market.facts.ETH,eligible:false}},blocks:{ETH:['liquidity']}}
 const p=await reason(c,'qa',m,book,{paused:false},[],{},()=>assert.fail())
 assert.equal(p.action,'hold');assert.match(p.reason,/liquidity/)
 await assert.rejects(reason(c,'qa',market,book,{paused:true},[],{},()=>assert.fail()),/paused/)
})
test('an interrupted challenge keeps its rolling claim across restarts',()=>{
 const history=[1,2,3].map(i=>({completed:t-i*1000,status:'hold',plan:{action:'hold'},eligible:['ETH']}))
 const row={panelRequested:true,at:t-10000,panelRequestedAt:t-8000,status:'interrupted'}
 assert.equal(revisit([...history,row],market,book),false)
 assert.equal(revisit([...history,{...row,at:t-86400001,panelRequestedAt:t-86400000}],market,book),true)
})
test('forced challenge skips screening, preserves signals and shields seats from old advice',async()=>{
 const c=profile('crypto')
 const rows=[1,2,3].map(i=>({completed:t-i*1000,status:'hold',plan:{action:'hold'},eligible:['ETH']}))
 const data=new Map([['intraday.json',{history:[...rows,{id:'qa',status:'checking'}]}]])
 c.store={has:k=>data.has(k),get:k=>structuredClone(data.get(k)),put:(k,v)=>data.set(k,structuredClone(v)),append:()=>{}}
 c.src={get:()=>({limits:'Owner limits'})}
 const seen=[]
 const plan=await reason(c,'qa',market,book,{paused:false},[{reason:'OLD_VOTE'}],{symbol:'ETH',source:'NOW_TEST'},async(model,prompt,cb)=>{
  cb({model,input:10,output:1})
  assert(!prompt.includes('OLD_VOTE'));assert(prompt.includes('NOW_TEST'));assert(!prompt.includes('No intraday monitoring'))
  const d=JSON.parse(prompt.split('\n').at(-1)).data
  assert(d.seat||d.desks)
  seen.push(d)
  if(d.desks)return JSON.stringify({action:'hold',reason:'Test',weights:{},invalidation:'Test',nextWatch:[],shortTerm:'Test',longTerm:'Test',execution:'Test',grounds:{}})
  return JSON.stringify({thesis:'Test',objection:'Test',changeIf:'Test'})
 })
 assert.equal(plan.action,'hold')
 assert.equal(seen.length,8)
 assert(data.get('intraday.json').history.at(-1).panelRequestedAt>0)
})

test('a failed panel is traceable without copying provider details or counting a decision',async()=>{
 const {incompleteReview}=await import('./status.mjs')
 const c=profile('crypto'),receipts=[]
 const rows=[1,2,3].map(i=>({completed:t-i*1000,status:'hold',plan:{action:'hold'},eligible:['ETH']}))
 const data=new Map([['intraday.json',{history:[...rows,{id:'evt_qa',status:'checking'}]}]])
 c.store={has:k=>data.has(k),get:k=>structuredClone(data.get(k)),put:(k,v)=>data.set(k,structuredClone(v)),append:x=>receipts.push(x)}
 c.src={get:()=>({limits:'test'})}
 await assert.rejects(reason(c,'evt_qa',market,book,{paused:false},[],{symbol:'ETH'},async(model,prompt,usage)=>{
  if(Array.isArray(JSON.parse(prompt.split('\n').at(-1)).data.data))throw Error('429 private diagnostic')
  usage({model,input:80,output:5,cachedInput:0})
  return JSON.stringify({thesis:'Test',objection:'Test',changeIf:'Test'})
 }),e=>e.code==='provider-limit'&&!e.message.includes('private'))
 assert.equal(receipts.length,5)
 const row={id:'evt_qa',status:'blocked',panelRequested:true,panelRequestedAt:t,error:'provider-limit'}
 const issue=incompleteReview(row,[...receipts,{...receipts[4],day:'other'},{...receipts[4],id:'another'}],t+500)
 assert.equal(issue.failed,2)
 assert.deepEqual(issue.stages,['AI Council'])
 assert.equal(issue.usage.calls,5)
 assert.equal(issue.usage.unpriced,2)
 assert.equal(issue.usage.usd,null)
 assert(issue.usage.knownUSD>0)
 assert.equal(issue.until,t+86400000)
 assert.match(issue.summary,/Provider limit reached/)
 assert(!JSON.stringify({issue,receipts}).includes('private diagnostic'))
 assert.equal(incompleteReview(row,receipts,t+86400000).until,null)
 assert(!incompleteReview({...row,status:'hold'},receipts,t))
 assert(!incompleteReview({...row,plan:{}},receipts,t))
})

for(const fault of ['mixed','json','shape','unpriced','one','mismatch','unattributed'])test('incomplete '+fault+' panel stops before critique and preserves seat evidence',async()=>{
 const {incompleteReview}=await import('./status.mjs')
 const c=profile('crypto'),receipts=[]
 const rows=[1,2,3].map(i=>({completed:t-i*1000,status:'hold',plan:{action:'hold'},eligible:['ETH']}))
 const data=new Map([['intraday.json',{history:[...rows,{id:'evt_qa',status:'checking'}]}]])
 c.store={has:k=>data.has(k),get:k=>structuredClone(data.get(k)),put:(k,v)=>data.set(k,structuredClone(v)),append:x=>receipts.push(x)}
 c.src={get:()=>({limits:'test'})}
 let n=0
 await assert.rejects(reason(c,'evt_qa',market,book,{paused:false},[],{symbol:'ETH'},async(model,prompt,usage)=>{
  const board=Array.isArray(JSON.parse(prompt.split('\n').at(-1)).data.data)
  const index=board?n++:-1
  if(board&&index===0)await new Promise(resolve=>setImmediate(resolve))
  if(board&&fault==='mixed')throw Error(index?'network private':'429 private')
  if(board&&fault==='one'&&index===0)throw Error('timeout private')
  const assigned=board&&fault==='mismatch'?'other':board&&fault==='unattributed'?undefined:model
  usage(board&&fault==='unpriced'?{model}:{model:assigned,input:50,output:5})
  if(board&&fault==='json')return 'private'
  if(board&&fault==='shape')return '{}'
  return JSON.stringify({thesis:'Test',objection:'Test',changeIf:'Test'})
 }))
 assert.equal(receipts.length,5)
 const issue=incompleteReview({id:'evt_qa',status:'blocked'},receipts,t)
 const causes={mixed:['provider-limit','provider-connection'],json:['reply-json','reply-json'],
  shape:['reply-unaccepted','reply-unaccepted'],unpriced:['usage-missing','usage-missing'],one:['provider-timeout'],
  mismatch:['model-mismatch','model-mismatch'],unattributed:['usage-missing','usage-missing']}
 assert.deepEqual(issue.seats.sort((a,b)=>a.seat.localeCompare(b.seat)).map(x=>[x.seat,x.failure]),causes[fault].map((x,i)=>['board'+i,x]))
 assert.equal(issue.usage.unpriced,['json','shape'].includes(fault)?0:fault==='one'?1:2)
 if(['mismatch','unattributed'].includes(fault))assert(receipts.filter(r=>!r.ok).every(r=>r.apiEquivalentUSD===null))
 assert(!receipts.some(x=>x.stage.startsWith('challenge')||x.stage==='ceo'))
 assert(!JSON.stringify({receipts,issue}).includes('private'))
})
