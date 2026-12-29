import test from 'node:test'
import assert from 'node:assert/strict'
import {coverage, changes, costs, observe, readMeter} from './freshness.mjs'
import {recorded,recentPlans} from './journal.mjs'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const day = 86400000, now = Date.parse('2026-12-29T04:00:00Z')
const current = {day:'2026-12-28',closed:'2026-12-28',marked:now,book:{nav:50100}}
test('Recovery excludes blocked or out-of-order plans from the next review',()=>{
 const entry={at:90,completed:100,status:'hold',plan:{action:'hold',at:95}}
 const rejected=[{blocked:[{blocked:'ineligible'}]},{attempts:[{blocked:'owner'}]},{completed:101},{at:105},
  {plan:{action:'hold',at:89}},{plan:{action:'hold',at:101}}].map(patch=>({...entry,...patch}))
 assert(rejected.every(h=>recorded(h,100).inconsistent))
 assert.deepEqual(recentPlans({history:[entry,...rejected]},100),[entry])
})
test('Recovery reconciles timestamps and duplicate attempts on its published meter prefix',t=>{
 const root=mkdtempSync(join(tmpdir(),'ken-meter-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const history=[{id:'event',at:90,completed:100,plan:{action:'hold'}}]
 const receipt={id:'strong-both',day:'event',stage:'ceo',ok:true,start:95,ms:5,apiEquivalentUSD:.5}
 const read=rows=>{
  writeFileSync(join(root,'meter.ndjson'),rows.map(r=>JSON.stringify(r)+'\n').join(''))
  return readMeter(root,history,undefined,100).summary
 }
 const late=read([{...receipt,ms:6}])
 assert.equal(late.ai,null)
 assert.equal(late.knownAI,0)
 const undated=read([{...receipt,start:undefined}])
 assert.equal(undated.ai,null)
 assert.equal(undated.missingMeter,true)
 assert.equal(undated.knownAI,0)
 assert.equal(read([{...receipt,ms:undefined}]).ai,.5)
 assert.equal(read([receipt,{...receipt,ok:false}]).ai,1)
 const twice=read([receipt,receipt])
 assert.equal(twice.ai,null)
 assert.equal(twice.knownAI,.5)
 assert.equal(twice.calls,1)
})
test('a fresh crypto mark never masks missing equity closes',()=>{
 for (const kind of ['us','mixed']){
  const lag=coverage(kind,{...current,closed:'2026-12-21'},now)
  assert.deepEqual(lag,{missing:true,required:'2026-12-28',confirmed:'2026-12-21'})
  assert.equal(coverage(kind,current,now).missing,false)
  assert.equal(coverage(kind,current,Date.parse('2026-12-29T15:00:00Z')).missing,true)
  assert.equal(coverage(kind,{...current,day:'2026-12-29'},Date.parse('2026-12-29T15:00:00Z')).missing,false)
 }
 for(const kind of ['tokens','crypto'])assert.equal(coverage(kind,{},now).missing,false)
})
test('early close, holiday and normal trading day respect New York session dates',()=>{
 const s={day:'2026-12-24',closed:'2026-12-24'}
 for(const time of ['2026-12-24T18:01Z','2026-12-25T15:05Z','2026-12-28T14:27Z']){
  assert.equal(coverage('mixed',s,Date.parse(time)).missing,false)
 }
 assert.equal(coverage('us',{...s,closed:'2026-12-23'},Date.parse('2026-12-24T18:01Z')).missing,true)
})
test('no backfill or distant substitutes for rolling windows',()=>{
 const samples=[{at:now-8*day,nav:1},{at:now-day-60000,nav:49800},{at:now-day+1,nav:90000}]
 assert.deepEqual(changes(current,samples,now,false),{period1:300,period7:null})
 for(const [t,missing] of [[now,true],[now+121000,false],[now-1,false]])
  assert.deepEqual(changes(current,samples,t,missing),{period1:null,period7:null})
})
test('partial provider coverage preserves the known subtotal, never a fictitious total',()=>{
 assert.deepEqual(costs([{apiEquivalentUSD:2},{apiEquivalentUSD:null}]),{ai:null,knownAI:2,unpriced:1})
 assert.equal(costs([{apiEquivalentUSD:0}]).ai,0)
})

test('rolling marks stay scoped to this intake and never manufacture a missing week',()=>{
 const files=new Map()
 const out={has:key=>files.has(key),get:key=>structuredClone(files.get(key)),put:(key,v)=>files.set(key,structuredClone(v))}
 const fund={...current,opening:{seed:'test',at:now-20*day}}
 const sample=(offset,nav,missing=false)=>observe(out,'mixed',{...fund,marked:now+offset,book:{nav}},now+offset,missing)
 sample(-9*day,100)
 sample(-7*day,300)
 sample(-day,400)
 sample(-day+1000,499)
 sample(-600000,123,true)
 assert.deepEqual(sample(0,500),{period1:100,period7:200})
 assert.equal(files.get('marks-mixed.json').samples.length,3)
 fund.opening.at++
 assert.deepEqual(sample(0,550),{period1:null,period7:null})
 assert.equal(files.get('marks-mixed.json').samples.length,1)
})
import {englishPrompt,displayText} from './english.mjs'
test('English output keeps the evidence and the owner profile intact',()=>{
 const payload='\nPolicy\nUse Vietnamese for prose.\n{"quote":"Use Vietnamese for prose."}'
 const old='Internal. Use Vietnamese for prose. Return JSON.'
 const changed=englishPrompt(old+payload)
 assert(changed.startsWith('Internal. Use English'))
 assert(changed.endsWith(payload))
 assert.equal(displayText('Review a café in São Paulo.'),'Review a café in São Paulo.')
 assert.equal(displayText('Đã kiểm tra.'),'The original text is available in the linked source record.')
})
