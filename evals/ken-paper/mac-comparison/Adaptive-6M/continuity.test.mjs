import {test} from 'node:test'
import assert from 'node:assert/strict'
import {requiredDay,newsSlot,checkNews,observe,decidedAt,dailyDecidedAt} from './continuity.mjs'
import {pairedSignals} from './status.mjs'
const t=Date.parse('2026-12-29T11:35:00+07:00')
const store=()=>{const m=new Map();return {has:k=>m.has(k),get:k=>structuredClone(m.get(k)),put:(k,v)=>m.set(k,structuredClone(v)),m}}
test('Ordinary decisions fit the event claim and completion, daily plans precede settlement',()=>{
 const control={signal:{symbol:'ETH',at:89},at:90,completed:100,version:1,status:'hold',plan:{action:'hold',at:95}}
 const adaptive={...control,controlAt:90,controlVersion:1}
 const pair=(x,y)=>pairedSignals([x],[y],80,105)
 assert.equal(pair(control,adaptive).counts.bothHeld,1)
 const daily={at:101,controlAt:100,review:true,plan:control.plan}
 assert(dailyDecidedAt(daily,105))
 assert(!dailyDecidedAt({...daily,controlAt:102},105))
 assert(!dailyDecidedAt({...daily,plan:{action:'hold',at:101}},105))
 for(const at of [89,101,'95']){
  const plan={action:'hold',at}
  assert(!decidedAt({...adaptive,plan},105))
  for(const p of [pair({...control,plan},adaptive),pair(control,{...adaptive,plan})]){
   assert.equal(p.counts.unsettled,1)
   assert.equal(p.counts.bothDecided,0)
   assert.equal(p.last,undefined)
  }
 }
})
test('equity and UTC review dates respect holidays and cutoff',()=>{
 assert.equal(requiredDay('us',t),'2026-12-28')
 assert.equal(requiredDay('us',Date.parse('2026-12-28T13:00Z')),'2026-12-24')
 assert.equal(requiredDay('us',Date.parse('2026-12-29T15:00Z')),'2026-12-29')
 assert.equal(requiredDay('crypto',t),'2026-12-28')
 assert.equal(requiredDay('crypto',Date.parse('2026-12-29T16:35Z')),'2026-12-29')
})
test('news only runs once in each existing slot, no catch-up or silent retry after a failure',async()=>{
 const st=store()
 assert.equal(newsSlot(t-1),null)
 assert.equal(newsSlot(t+300000),null)
 assert.equal(newsSlot(t+3600000),null)
 assert.equal(newsSlot(t+9*3600000),t+9*3600000)
 assert.equal(newsSlot(Date.parse('2027-06-22T11:35:00+07:00')),null)
 let n=0
 const refresh=async()=>{n++;throw Error('offline')}
 await assert.rejects(checkNews(st,t,refresh))
 await checkNews(st,t+1000,refresh)
 assert.equal(n,1)
 assert.equal(st.get('news-slot.json').status,'unavailable')
 await checkNews(st,t+3*3600000,async()=>({at:t+3*3600000}))
 assert.equal(st.get('news-slot.json').status,'checked')
})
test('observations only store fresh positive marks once per window across restarts',()=>{
 const c={store:store(),kind:'crypto',seed:{companies:{'strong-both':{watch:['ETH','SOL','ADA']}}}}
 const p={at:t,rows:[{market:'crypto',active:true,current:1,indicators:{ETH:{at:t,price:10},SOL:{at:t-60001,price:5},BTC:{at:t+1,price:1},ADA:{at:t,price:-1}}}]}
 assert(!observe(c,{...p,at:t-60000},t))
 assert(!observe(c,{...p,rows:[{...p.rows[0],current:0}]},t))
 assert(observe(c,p,t))
 delete c.lastObservation
 assert(!observe(c,p,t+100))
 assert(!observe(c,p,t+300000))
 const [log]=c.store.m.values()
 assert.equal(log.samples.length,1)
 assert.deepEqual(log.samples[0].missing,['SOL','ADA','BTC'])
 assert.deepEqual(Object.keys(log.samples[0].prices),['ETH'])
})
test('a transient quote timeout can retry only once before analysis while the signal is current',async()=>{
 const {freshResearch}=await import('./events.mjs')
 let n=0
 const timeout=new DOMException('timeout','TimeoutError')
 const get=async()=>{if(++n===1)throw timeout;return 'ok'}
 assert.equal(await freshResearch({},{at:t},get,()=>t+10000),'ok')
 assert.equal(n,2)
 n=0
 await assert.rejects(freshResearch({},{at:t},get,()=>t+45000))
 assert.equal(n,1)
 n=0
 await assert.rejects(freshResearch({},{at:t},async()=>{n++;throw Error('other')},()=>t))
 assert.equal(n,1)
})
test('the last complete US session waits for closing data, including early market closes', async()=>{
 const {latestClose,reviewKey}=await import('./review.mjs')
 const {profile}=await import('./policy.mjs')
 assert.equal(latestClose(Date.parse('2026-12-24T18:10Z')),'2026-12-23')
 assert.equal(latestClose(Date.parse('2026-12-24T18:21Z')),'2026-12-24')
 assert.equal(latestClose(Date.parse('2026-12-28T18:21Z')),'2026-12-24')
 assert.equal(reviewKey(profile('us'),t),'screen-2026-12-28.json')
 assert.equal(reviewKey(profile('crypto'),t),undefined)
 assert.equal(reviewKey(profile('crypto'),Date.parse('2026-12-29T16:37Z')),'screen-2026-12-29.json')
})
test('read-only market reviews have no execution routes or control writes',async()=>{
 const {readFileSync}=await import('node:fs')
 for(const file of ['continuity','review','historical-reader']){
  const src=readFileSync(new URL('./'+file+'.mjs',import.meta.url),'utf8')
  assert.doesNotMatch(src,/place_.*order|\btransact\(|\.mirror\(|connect\(true\)|from '[^']*(?:broker|monitor\/paper)\.mjs'/)
  assert.doesNotMatch(src,/\b(?:src|live)\.(?:put|write|append)\(/)
 }
})
test('a live process cannot hide missing, partial or expired market quotes',async()=>{
 const {quoteHealth}=await import('./continuity.mjs')
 const c={kind:'crypto',seed:{companies:{'strong-both':{watch:['ETH','SOL']}}}}
 const fresh={at:t,price:100}
 const row={market:'crypto',active:true,current:3,indicators:{ETH:fresh,SOL:fresh,BTC:fresh}}
 const check=(over={},age=0)=>quoteHealth(c,{at:t-age,rows:[{...row,...over}]},t,true)
 assert.equal(check().status,'current')
 assert.equal(check({current:1}).status,'partial')
 assert.equal(check({current:0}).status,'stale')
 assert.equal(check({},60000).status,'stale')
 assert.equal(check({},-1).status,'stale')
 assert.equal(check({indicators:{ETH:fresh,SOL:{at:t+1,price:5},BTC:{at:t-60000,price:1}}}).current,1)
 assert.equal(check({indicators:{ETH:{at:t,price:-1}}}).status,'stale')
 assert.equal(quoteHealth(c,null,t,false).status,'closed')
})
