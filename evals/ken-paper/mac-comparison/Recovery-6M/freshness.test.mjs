import test from 'node:test'
import assert from 'node:assert/strict'
import {coverage, changes, costs, observe} from './freshness.mjs'
const day = 86400000, now = Date.parse('2026-12-29T04:00:00Z')
const current = {day:'2026-12-28',closed:'2026-12-28',marked:now,book:{nav:50100}}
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
