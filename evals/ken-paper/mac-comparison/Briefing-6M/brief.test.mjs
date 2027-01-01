import test from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {assess,feed,refresh,packet,normalize,lock,hours,safe} from './news.mjs'
import {brief,compose,intraday,render,reportingWindow,slotAt,usage,performance,periodUsage,ethTestCost,compareDay} from './brief.mjs'
import {withNews} from './research.mjs'
import {storage,top} from '../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs'
const now=Date.parse('2026-12-21T15:00:00Z'), iso=x=>new Date(x).toISOString()
const row=(id=1,title='Earnings miss')=>({id,created_at:iso(now-60000),updated_at:iso(now-1000),symbols:['MSFT'],headline:title,url:'https://example.org/item/'+id,summary:'Statement',source:'test'})
const base=t=>{
 const path=mkdtempSync(join(tmpdir(),'ken-brief-fixture-'))
 t.after(()=>rmSync(path,{force:true,recursive:true}))
 return storage(path)
}
const fake=(models=[],tier='noise',symbol='MSFT')=>async(model,prompt,meter)=>{
 models.push(model)
 meter({model,input:222,output:55,cachedInput:4})
 if(model===top)return JSON.stringify({items:[{i:0,symbol,fact:'example',channel:'costs',near:'limited',long:'longer',counter:'discounted',verify:'filing',confidence:'low'}]})
 return JSON.stringify({items:[{i:0,tier}]})
}
const open=(rows)=>async write=>{assert.equal(write,false);return {read:async name=>{assert.equal(name,'get_news');return {news:rows}},close(){}}}
test('News strips adjacent trackers without dropping source identifiers or accepting control characters',()=>{
 const article={...row(1,'Revenue\u0000rose\u0085again'),url:'https://example.org/story?utm_source=x&UTM_medium=y&id=4&utm_source=z&id=7#top'}
 const [result]=normalize([article],['MSFT'],now)
 assert.equal(result.url,'https://example.org/story?id=4&id=7')
 assert.equal(result.title,'Revenue rose again')
 for(const c of ['\u0000','\u001f','\u007f','\u0085','\u202e','\u2066'])assert.equal(safe.safeParse('A'+c+'B').success,false)
 assert.equal(safe.safeParse('Café tăng 5%').success,true)
})
test('Only watchlist HTTPS stories within 72h, no duplicates or future articles',()=>{
 const a=normalize([row(),row(),{...row(2),created_at:iso(now+1)},{...row(3),updated_at:iso(now+1)},{...row(4),created_at:iso(now-73*hours)},{...row(5),symbols:['FOO']},{...row(6),url:'javascript:alert(1)'},{...row(7),symbols:['GOOG']}],['MSFT','GOOGL'],now)
 assert.deepEqual(a.map(x=>x.symbols),[['MSFT'],['GOOGL']])
})
test('Paper connector is read-only and closes when paginated fetch fails',async()=>{
 let closed=0,n=0
 await assert.rejects(feed(['MSFT'],now,async write=>({close(){closed++},async read(op,q){
  assert.equal(write,false);assert.equal(op,'get_news')
  if(!n++)return {news:[row()],next_page_token:'page2'}
  assert.equal(q.page_token,'page2');throw Error('feed offline')
 }})),/feed offline/)
 assert.equal(closed,1)
})
test('Triage alone is sufficient for routine news. Duplicate reads do not incur more calls',async t=>{
 const s=base(t),models=[],items=[row(1,'Routine calendar')],f=fake(models)
 await refresh(s,now,['MSFT'],[],open(items),f)
 const cached=await refresh(s,now+5000,['MSFT'],[],open(items),f)
 assert.equal(cached.cached,true);assert.equal(cached.newCount,0)
 await refresh(s,now+hours,['MSFT'],[],open(items),f)
 assert.deepEqual(models,['gpt-6.1-terra'])
 assert.equal(packet(s,now+hours).items.length,0)
})
test('Critical items and holdings override a mistaken low priority grade',async t=>{
 for(const [headline,held] of [['Earnings miss',[]],['Routine calendar',['MSFT']]]){
  const s=base(t),models=[]
  await refresh(s,now,['MSFT'],held,open([row(1,headline)]),fake(models))
  assert.deepEqual(models,['gpt-6.1-terra',top]);assert.equal(packet(s,now).items.length,1)
 }
})
test('Unclear items go to the senior analyst; unrelated tickers are rejected',async t=>{
 const models=[]
 await assert.rejects(assess(base(t),normalize([row(1,'Unusual')],['MSFT'],now),[],fake(models,'unclear','XOM')))
 assert.deepEqual(models,['gpt-6.1-terra',top])
})
test('Empty feed makes zero model calls. Stale or unavailable evidence is excluded',async t=>{
 const s=base(t),models=[]
 await refresh(s,now,['MSFT'],[],open([]),fake(models));assert.equal(models.length,0)
 await refresh(s,now+hours,['MSFT'],[],open([row()]),fake(models));assert.equal(packet(s,now+hours).items.length,1)
 assert.equal(packet(s,now+3*hours).items.length,0)
 s.put('feed.json',{ok:false,at:now+hours});assert.equal(packet(s,now+hours).items.length,0)
})
test('Updated article at same URL supersedes old content',async t=>{
 const s=base(t)
 for (const version of [0,1])await refresh(s,now+version*hours,['MSFT'],[],open([{...row(),summary:'version '+version,updated_at:iso(now-500+version*hours)}]),fake())
 assert.deepEqual(s.get('news.json').items.map(x=>x.summary),['version 1'])
})
test('No duplicate run while locked',async t=>{
 const s=base(t)
 await lock(s.root,'news',async()=>{await assert.rejects(lock(s.root,'news',()=>{}),/EEXIST/)})
})
test('Scheduled session research preserves all eligibility and passes only advisory data',async t=>{
 const s=base(t)
 await refresh(s,now,['MSFT'],[],open([row()]),fake())
 const day='2026-12-21',digest=packet(s,now)
 const original={day,venue:'Alpaca IEX USD',facts:{MSFT:{eligible:false}},review:false,rule:'Preserve'}
 const wrapped=withNews(s,digest,day)
 wrapped.put(day+'_research.json',original)
 const saved=s.get(day+'_research.json')
 assert.equal(saved.kenEquityNews.items[0].symbol,'MSFT')
 assert.equal(saved.kenEquityNews.items[0].url,undefined)
 assert.equal(saved.review,false);assert.deepEqual(original.facts,saved.facts)
 assert(!original.kenEquityNews)
 wrapped.put('journal.json',{v:1});assert.deepEqual(s.get('journal.json'),{v:1})
})
test('Three-day slots cross midnight in Vietnam, no repeated calls for a cached report',async t=>{
 const slot=Date.parse('2026-12-24T10:35:00Z')
 assert.equal(slotAt(slot),slot)
 assert.equal(slotAt(slot+72*hours-1),slot);assert.equal(slotAt(slot+72*hours),slot+72*hours)
 const s=base(t)
 let calls=0
 const gen=async(model,prompt,cb)=>{
  assert.equal(model,top);calls++
  cb({model,input:100,output:3})
  return JSON.stringify({decision:'A',reason:'B',changes:'C',equities:'D',watch:'E'})
 }
 const report=await compose(s,'slot_check',{},gen)
 assert.deepEqual(await compose(s,'slot_check',{},gen),report)
 assert.equal(calls,1)
})
test('Report refuses a substituted model or a forged link',async t=>{
 for(const corrupt of ['model','link'])await assert.rejects(compose(base(t),'probe',{},async(m,p,cb)=>{
  cb({model:corrupt==='model'?'wrong':m,input:100,output:3})
  return JSON.stringify({decision:corrupt==='link'?'https://example.org':'OK',reason:'B',changes:'C',equities:'D',watch:'E'})
 }))
})
test('Unverified news and report models retain their token evidence without a requested-model price',async t=>{
 for(const stage of ['triage','ownerBrief'])for(const model of ['other',undefined]){
  const receipts=[],store={...base(t),append:r=>receipts.push(r)}
  const evidence={model,input:1000,output:100}
  const generate=async(m,p,cb)=>{cb(evidence);return '{}'}
  if(stage==='triage')await assert.rejects(assess(store,normalize([row()],['MSFT'],now),[],generate),/Unexpected model/)
  else await assert.rejects(compose(store,'probe',{},generate),/Unverified reporting model/)
  assert.equal(receipts.length,1)
  const [r]=receipts
  assert.equal(r.stage,stage)
  assert.equal(r.ok,false)
  assert.equal(r.modelSource,'requested')
  assert.deepEqual(r.usage,evidence)
  assert.equal(r.apiEquivalentUSD,null)
  assert.deepEqual(usage(receipts),{calls:1,tokens:1100,knownTokens:1100,missingTokens:0,knownUSD:0,usd:null,unpriced:1})
 }
})
test('Verified usage is priced even when the model reply fails validation',async t=>{
 const receipts=[],store={...base(t),append:r=>receipts.push(r)}
 const generate=async(model,p,cb)=>{cb({model,input:1000,output:100});return '{}'}
 await assert.rejects(assess(store,normalize([row()],['MSFT'],now),[],generate))
 await assert.rejects(compose(store,'probe',{},generate))
 assert.equal(receipts.length,2)
 assert(receipts.every(r=>!r.ok&&r.apiEquivalentUSD>0))
 assert.equal(usage(receipts).unpriced,0)
})
test('No fills inferred, missing costs are marked unknown',()=>{
 const u=usage([{usage:{input:1,output:2},apiEquivalentUSD:null}])
 assert.equal(u.usd,null)
 const s=render({now:'time',pulseAgeSec:130,monitors:[],broker:{ok:false,error:'missing receipt'},news:{status:'missing'},usage:{all:u,news:u}}, {decision:'hold',reason:'risk',changes:'unknown',equities:'closed',watch:'price'},u)
 assert.match(s,/missing receipt/);assert.doesNotMatch(s,/Cumulative strategy fills/)
 assert.match(s,/unknown cost/);assert.match(s,/Monitoring data are stale/)
})

test('Daily, seven-day and cumulative fees use distinct periods and baselines',()=>{
 const book=(day,nav)=>({day,accounts:{benchmark:{nav,maxDrawdown:0.5,fees:13}}})
 const rows=[book('2026-12-20',50400),book('2026-12-26',50100),book('2026-12-27',50300)]
 assert.deepEqual(performance({history:rows})[0],{arm:'benchmark',nav:50300,day:200,week:-100,peakLoss:0.5,fees:13})
 assert.equal(performance({history:rows.slice(0,1)})[0].week,null)
 const gap=[book('2026-12-17',50001),book('2026-12-28',50003)]
 assert.equal(performance({history:gap})[0].day,null)
 assert.equal(performance({history:gap})[0].week,null)
 assert.equal(performance({history:[rows[0],rows[2]]})[0].week,-100)
 assert.equal(performance({history:[rows[0],rows[2]]})[0].day,null)
 assert.equal(performance({history:[rows[0],...rows]})[0].week,null)
 const us=['2026-12-21','2026-12-24','2026-12-28'].map((day,i)=>({
  ...book(day,50000+100*i),at:Date.parse(day)+16*3600000,closed:Date.parse(day)+21*3600000
 }))
 assert.equal(performance({history:us},'us')[0].day,100)
 assert.equal(performance({history:us},'us')[0].week,200)
 for(const i of [0,1]){
  const altered=structuredClone(us)
  altered[i].closed=altered[i].at+60000
  const r=performance({history:altered},'us')[0]
  assert.equal(r.day,i===1?null:100)
  assert.equal(r.week,i===0?null:200)
 }
 assert.equal(performance({history:[us[0],us[2]]},'us')[0].day,null)
 assert.equal(performance({history:us})[0].day,null)
 assert.deepEqual(performance({history:[]}),[])
})
test('The same daily story reaches the selected Ken, finance and council contexts with intact risk flags',async t=>{
 const s=base(t)
 await refresh(s,now,['MSFT'],[],open([row()]),fake())
 const day='2026-12-21'
 withNews(s,packet(s,now),day).put(day+'_research.json',{day,venue:'Alpaca IEX USD',facts:{MSFT:{eligible:false}},review:true,rule:'limits apply'})
 const market=s.get(day+'_research.json')
 const {company}=await import('../Paper-6M-runtime-806269f174/evals/ken-paper/company.mjs')
 const {readFileSync}=await import('node:fs')
 const org=JSON.parse(readFileSync(join(process.env.U,'seed.json'))).companies['strong-both']
 s.put('owner.json',{})
 const calls=[]
 const gen=async(model,prompt,meter)=>{
  assert.equal(model,top)
  assert(prompt.includes('kenEquityNews')&&prompt.includes('"eligible":false')&&prompt.includes('"counter":"discounted"'))
  meter({model,input:40,output:20})
  calls.push(prompt)
  if(prompt.includes('As Ken, decide'))return JSON.stringify({action:'hold',weights:{},grounds:{},reason:'closed',nextWatch:[],shortTerm:'short',longTerm:'long',invalidation:'watch',execution:'none'})
  return JSON.stringify({thesis:'test',objection:'test',changeIf:'test'})
 }
 const result=await company('strong-both',s,gen).decide(day,org,{market,book:{positions:{}}})
 assert.equal(result.action,'hold')
 assert.equal(calls.length,org.desks.length+2*org.board.length+1)
})

test('decisions omit blocked attempts and stale daily comparisons show no new profit',async()=>{
 const {compareDay}=await import('./brief.mjs')
 const now=Date.parse('2026-12-29T14:00Z')
 const l={history:['hold','blocked','checking'].map((status,i)=>({status,at:now-100+i,completed:now-10+i,signal:{symbol:'ETH'}}))}
 const r=intraday({market:'crypto',active:true,current:0,indicators:{},symbols:['ETH']},now-1000,now,l)
 assert.equal(r.decisions,1);assert.equal(r.blocked,1);assert.equal(r.last.status,'hold')
 const v=compareDay({history:[{day:'2026-12-21',at:now-8*86400000,accounts:{cash:{nav:50500}}}]},'us',now)
 assert(v.gap);assert.equal(v.comparison[0].week,null);assert.equal(v.comparison[0].day,null)
 const u=usage([{apiEquivalentUSD:0.25,usage:{input:10,output:21}},{usage:{}}])
 assert.equal(u.usd,null);assert.equal(u.knownUSD,.25);assert.equal(u.knownTokens,31);assert.equal(u.unpriced,1)
})

test('daily briefing hides rejected proposals but keeps genuine partial fills',async()=>{
 const {compareDay}=await import('./brief.mjs')
 const now=Date.parse('2026-12-29T18:00Z')
 const fill={symbol:'ETH',side:'buy',qty:1,price:10}
 const read=(account,plan={action:'target',weights:{ETH:2}})=>compareDay({history:[{day:'2026-12-29',at:now-10,
  accounts:{'strong-both':{nav:50000,...account}},intents:{'strong-both':{...plan,reason:'Proposal'}}}]},'crypto',now)
 for(const account of [{attempts:[{blocked:'ineligible'}],trades:[]},{trades:[{refused:true,reason:'drawdown'}]}]){
  const row=read(account)
  assert.equal(row.blocked,true)
  assert.equal(row.reason,undefined)
  assert.deepEqual(row.reference,[])
 }
 const mixed=read({trades:[{refused:true},fill]})
 assert.deepEqual(mixed.reference,[fill])
 assert.equal(mixed.reason,undefined)
 assert.equal(read({trades:[fill]}).reason,'Proposal')
 const invalid={action:'hold',weights:{ETH:2}}
 const rejected=read({trades:[fill]},invalid)
 assert.equal(rejected.reason,undefined)
 assert.deepEqual(rejected.reference,[fill])
 const history=[{at:now-5,completed:now-4,status:'hold',reason:'Screened'},
  {at:now-3,completed:now-2,status:'hold',plan:invalid,reason:'Contradiction'}]
 const report=intraday({market:'crypto',active:true,current:0,indicators:{},symbols:['ETH']},now-10,now,{history})
 assert.equal(report.decisions,1)
 assert.equal(report.last.reason,'Screened')
})

test('a missing report is a calendar boundary, not proof of prior delivery',t=>{
 const s=base(t),prev=Date.parse('2026-12-27T10:35:00Z'),slot=prev+72*hours
 const key='report_slot_'+prev+'.json'
 assert.deepEqual(reportingWindow(s,slot),{since:prev,window:'scheduled'})
 for(const at of [prev-1,prev+3600000,slot+1]){
  s.put(key,{at,author:'Ken CEO',text:'Prior'})
  assert.equal(reportingWindow(s,slot).window,'scheduled')
 }
 s.put(key,{at:prev+200,author:'Ken CEO',text:'Prior'})
 assert.deepEqual(reportingWindow(s,slot),{since:prev+200,window:'prior-report'})
 for(const cutoffMs of [null,prev-1,prev+201]){
  s.put(key,{at:prev+200,cutoffMs,author:'Ken CEO',text:'Prior'})
  assert.equal(reportingWindow(s,slot).window,'scheduled')
 }
})

const capture=async(store,at,open,since)=>({
 now:iso(at),since:iso(since),sinceMs:since,pulseAgeSec:0,monitors:[],broker:{ok:false,error:'Fixture'},
 news:{status:'checked',items:[]},usage:periodUsage([store.root],since,at)
})
const answer=JSON.stringify({decision:'Hold',reason:'Risk',changes:'Check',equities:'Closed',watch:'Price'})
test('A retry keeps the original millisecond cutoff for the next decisions and receipts',async t=>{
 const store=base(t),slot=Date.parse('2026-12-27T10:35:00Z'),cutoff=slot+1234,retry=slot+120000
 let calls=0
 const generate=async(model,prompt,cb)=>{
  cb({model,input:1000,output:100})
  if(++calls===1)throw Error('Interrupted')
  return answer
 }
 await assert.rejects(brief('report',cutoff,{store,capture,generate}),/Interrupted/)
 assert.equal(store.get('context_slot_'+slot+'.json').cutoffMs,cutoff)
 store.append({id:'us-news',stage:'impact',start:cutoff-1,ms:2,usage:{input:5,output:6},apiEquivalentUSD:.01})
 const out=await brief('report',retry,{store,capture:assert.fail,generate})
 assert.equal(out.at,retry)
 assert.equal(out.cutoffMs,cutoff)
 assert.match(out.text,/Report generation · 2 calls · 2,200 tokens · 0\.024 USD equivalent/)
 const {since,window}=reportingWindow(store,slot+72*hours)
 assert.equal(window,'prior-report')
 assert.equal(since,cutoff)
 assert.equal(periodUsage([store.root],since,retry).news.usd,.01)
 const history=[cutoff,cutoff+1].map(completed=>({at:cutoff-1,completed,status:'hold'}))
 assert.equal(intraday({market:'crypto',indicators:{},symbols:[]},since,retry,{history}).decisions,1)
})
test('Cached answers without a successful matching receipt show incomplete generation costs and never call again',async t=>{
 for(const partial of ['none','unpriced','priced']){
  const store=base(t),slot=Date.parse('2026-12-27T10:35:00Z')
  const broken={...store,append(){throw Error('Receipt unavailable')}}
  const generate=async(model,prompt,cb)=>{cb({model,input:1000,output:100});return answer}
  await assert.rejects(brief('report',slot,{store:broken,capture,generate}),/Receipt unavailable/)
  if(partial!=='none'){
   const r={id:'strong-ken',day:'slot_'+slot,stage:'ownerBrief',model:top,ok:true,start:slot,usage:{model:top,input:1000,output:100},apiEquivalentUSD:.012}
   for(const change of [{id:'strong-both'},{stage:'ceo'},{day:'other'}])store.append({...r,...change})
   const failed=partial==='unpriced'?{usage:null,apiEquivalentUSD:null}:{}
   store.append({...r,...failed,ok:false})
  }
  const out=await brief('report',slot+1,{store,capture:assert.fail,generate:assert.fail})
  const cost=out.text.split('\n').find(line=>line.startsWith('Report generation'))
  assert.match(cost,/Missing receipt for the completed report · total calls, tokens and cost unknown/)
  assert.doesNotMatch(cost,/0 calls|0 USD equivalent/)
  if(partial==='priced')assert.match(cost,/1 recorded call · 1,100 known tokens · 0\.012 USD known/)
  else assert.doesNotMatch(cost,/known tokens|USD known/)
 }
})
test('A missing briefing receipt carries into its completion period until the matching receipt returns',async t=>{
 const store=base(t),slot=Date.parse('2026-12-27T10:35:00Z'),next=slot+72*hours
 let clock=slot+1,receipt
 t.mock.method(Date,'now',()=>clock)
 const broken={...store,append(row){receipt=row;throw Error('Receipt unavailable')}}
 const generate=async(model,prompt,cb)=>{clock+=10;cb({model,input:1000,output:100});return answer}
 await assert.rejects(brief('report',slot,{store:broken,capture,generate}),/Receipt unavailable/)
 const totals=(since=slot,end=next)=>periodUsage([store.root],since,end).all
 const completed=clock
 assert.deepEqual(totals(slot,completed-1),usage([]))
 assert.deepEqual(totals(completed,next),usage([]))
 assert.equal(totals(slot,completed).missingReceipt,true)
 assert.equal(totals().calls,null)
 assert.equal(totals().tokens,null)
 assert.equal(totals().usd,null)
 clock=slot+100
 await brief('report',clock,{store,capture:assert.fail,generate:assert.fail})
 store.append({...receipt,ok:false})
 store.append({...receipt,day:'other'})
 assert.equal(totals().knownUSD,.024)
 assert.equal(totals().usd,null)
 clock=next+1
 const report=await brief('report',next,{store,capture,generate})
 assert.match(report.text,/Period AI · 2 recorded calls · 2,200 known tokens · 0\.024 USD known · Missing receipt/)
 store.append(receipt)
 assert.equal(totals().calls,3)
 assert.equal(totals().usd,.036)
 assert.equal(totals().tokens,3300)
})
test('A failed generation index write still preserves the usage receipt',async t=>{
 const store=base(t)
 const broken={...store,put(name,value){
  if(name==='brief-generations.json')throw Error('Index unavailable')
  store.put(name,value)
 }}
 const generate=async(model,prompt,cb)=>{cb({model,input:1000,output:100});return answer}
 await assert.rejects(compose(broken,'probe',{},generate),/Index unavailable/)
 assert.equal(periodUsage([store.root],0,Date.now()).all.usd,.012)
})
test('Calls belong to the period in which they finish and legacy receipts use their start',t=>{
 const s=base(t)
 const charge={usage:{input:10,output:2},apiEquivalentUSD:.01}
 s.append({...charge,id:'us-news',stage:'impact',start:now-20,ms:21})
 s.append({...charge,stage:'desk0',start:now-5,ms:5})
 s.append({...charge,stage:'board0',start:now+1})
 s.append({...charge,stage:'desk1',start:now,ms:0})
 const first=periodUsage([s.root],now-10,now),next=periodUsage([s.root],now,now+10)
 assert.equal(first.all.calls,2)
 assert.equal(first.desks,2)
 assert.equal(first.news.calls,0)
 assert.equal(next.all.calls,2)
 assert.equal(next.all.tokens,24)
 assert.equal(next.news.usd,.01)
 assert.equal(next.board,1)
 assert.equal(next.desks,0)
})

test('A missing meter with decision evidence cannot turn partial period costs into a total',t=>{
 const root=mkdtempSync(join(tmpdir(),'ken-period-'))
 t.after(()=>rmSync(root,{force:true,recursive:true}))
 const a=storage(join(root,'first')),b=storage(join(root,'second'))
 const places=[a.root,b.root]
 a.write('meter.ndjson',JSON.stringify({start:now,id:'test',usage:{input:15,output:5},apiEquivalentUSD:.005})+'\n')
 b.put('ledger.json',{history:[{at:now-50,completed:now,plan:{action:'hold'}}]})
 const report=periodUsage(places,now-100,now).all
 assert.equal(report.usd,null)
 assert.equal(report.tokens,null)
 assert.equal(report.knownUSD,.005)
 assert.equal(report.knownTokens,20)
 assert.equal(report.missingJournals,1)
 assert.equal(periodUsage(places,now,now+100).all.usd,0)
 b.put('ledger.json',{history:[{id:'run1',at:now-50,completed:now,status:'blocked'}]})
 b.put('strong-both_run1_ceo.json',{action:'hold'})
 const meter=()=>periodUsage(places,now-100,now).all
 assert.equal(meter().usd,null)
 const receipt={start:now,id:'strong-both',day:'run1',stage:'desk0',ok:true,usage:{input:2,output:5},apiEquivalentUSD:.01}
 b.append({...receipt,day:'earlier',stage:'ceo'})
 b.append(receipt)
 assert.equal(meter().usd,null)
 assert.equal(meter().knownUSD,.025)
 b.append({...receipt,stage:'ceo',ok:false})
 assert.equal(meter().usd,null)
 b.append({...receipt,stage:'ceo'})
 assert.equal(meter().usd,.045)
})

test('A duplicated endpoint has no defensible NAV, decision or comparison in either order',()=>{
 const at=Date.parse('2026-12-29T17:00Z')
 const entry=(stamp,nav)=>({at:stamp,day:iso(stamp).slice(0,10),accounts:{'strong-both':{nav}},
  intents:{'strong-both':{action:'hold',at:stamp-1,reason:'Reviewed'}}})
 const first=entry(at-86400000,50000),a=entry(at,48000),b=entry(at,53000)
 for(const history of [[first,a,b],[first,b,a]]){
  const result=compareDay({history},'crypto',at)
  assert(result.gap&&result.ambiguous)
  assert.deepEqual(result.comparison,[])
  assert.deepEqual(performance({history}),[])
  assert.equal(result.reason,undefined)
 }
 assert.equal(compareDay({history:[first,a]},'crypto',at).reason,'Reviewed')
 a.intents['strong-both'].at=at+1
 assert.equal(compareDay({history:[first,a]},'crypto',at+2).reason,undefined)
})
test('Intraday refusals count once and late proposals cannot displace a valid hold',()=>{
 const row={market:'crypto',indicators:{},symbols:[]}
 const original={status:'hold',at:90,completed:91,reason:'Valid'}
 const rejected={status:'hold',at:92,completed:93,plan:{action:'target',weights:{ETH:3},at:93}}
 const future={status:'hold',at:94,completed:95,plan:{action:'hold',at:96}}
 for(const denial of [{attempts:[{blocked:'ineligible'}]},{trades:[{refused:true}]}]){
  const r=intraday(row,89,100,{history:[original,{...rejected,...denial},future]})
  assert.deepEqual([r.records,r.decisions,r.blocked,r.last.reason],[3,1,1,'Valid'])
 }
})
test('Receipt dates bound the evidence, while earlier cached calls are not billed again',t=>{
 const s=base(t)
 s.put('ledger.json',{history:[{id:'event',at:91,completed:100,plan:{action:'hold'}}]})
 s.put('strong-both_event_ceo.json',{action:'hold'})
 const receipt={id:'strong-both',day:'event',stage:'ceo',start:95,ms:6,ok:true,apiEquivalentUSD:.5,usage:{input:2,output:3}}
 s.append(receipt)
 const total=end=>periodUsage([s.root],90,end).all
 assert.equal(total(100).usd,null)
 assert.equal(total(100).knownUSD,0)
 assert.equal(total(101).usd,null)
 assert.equal(total(101).knownUSD,.5)
 s.append({...receipt,start:81})
 assert.deepEqual(total(100),usage([]))
})
test('Duplicate receipts cannot inflate period usage across retries or independent books',t=>{
 const a=base(t),b=base(t)
 const receipt={id:'strong-both',day:'event',stage:'ceo',start:95,ms:4,ok:true,apiEquivalentUSD:.5,usage:{input:2,output:3}}
 for(const store of [a,b])store.append(receipt)
 a.append({...receipt,ok:false})
 const total=()=>periodUsage([a.root,b.root],90,100).all
 assert.equal(total().usd,1.5)
 a.append(receipt)
 assert.equal(total().usd,null)
 assert.equal(total().knownUSD,1.5)
 assert.equal(total().tokens,null)
 assert.equal(total().knownTokens,15)
 assert.equal(total().duplicateReceipts,true)
})
test('A cached news analysis needs a successful matching receipt within the reporting window',t=>{
 const s=base(t),cacheKey='v1_impact_item.json'
 const receipt={id:'us-news',stage:'impact',model:top,cacheKey,ok:true,start:96,ms:4,apiEquivalentUSD:.5,usage:{model:top,input:2,output:3}}
 s.put('news-generations.json',{[cacheKey]:100})
 const totals=()=>periodUsage([s.root],90,100)
 assert.deepEqual(periodUsage([s.root],90,99).all,usage([]))
 assert.deepEqual(periodUsage([s.root],100,110).news,usage([]))
 for(const patch of [{id:'other'},{cacheKey:'other'},{ok:false},{start:97},{start:95},{model:'other'},{stage:'triage'}]){
  s.write('meter.ndjson',JSON.stringify({...receipt,...patch})+'\n')
  assert.equal(totals().all.usd,null)
  assert.equal(periodUsage([s.root],90,101).news.usd,null)
  assert.equal(totals().news.tokens,null)
  assert.equal(totals().news.missingNews,true)
 }
 s.write('meter.ndjson',JSON.stringify(receipt)+'\n')
 assert.equal(totals().all.usd,.5)
 assert.equal(totals().news.usd,.5)
})
test('Receipt dates must match the owner report even when the later call is inside the window',t=>{
 const s=base(t)
 const receipt={id:'strong-ken',day:'slot_90',stage:'ownerBrief',model:top,usage:{model:top,input:2,output:3},ok:true,start:96,ms:4,apiEquivalentUSD:.5}
 s.put('brief-generations.json',{slot_90:100})
 for(const ms of [3,4,5]){
  s.write('meter.ndjson',JSON.stringify({...receipt,ms})+'\n')
  const {all}=periodUsage([s.root],90,110)
  assert.equal(all.usd,ms===4 ? .5 : null)
  assert.equal(all.knownUSD,.5)
 }
})
test('A cached news analysis survives a failed receipt write without a new generation or zero total',async t=>{
 const s=base(t),items=normalize([row(1,'Routine calendar')],['MSFT'],now)
 t.mock.method(Date,'now',()=>now)
 let saved
 const broken={...s,append:r=>{saved=r;throw Error('Missing meter')}}
 await assert.rejects(assess(broken,items,[],fake()),/Missing meter/)
 assert.equal(s.get('news-generations.json')[saved.cacheKey],now)
 assert.equal((await assess(s,items,[],assert.fail)).length,1)
 const period=()=>periodUsage([s.root],now-1,now)
 assert.equal(period().all.calls,null)
 assert.equal(period().news.usd,null)
 s.append(saved)
 assert.equal(period().all.usd,usage([saved]).usd)
 assert.equal(period().news.calls,1)
})
test('ETH test cash cost follows the matched receipts, never a fixed historical fee',()=>{
 const buy={cashBefore:200,cashAfter:190,unitsAfter:1,receipt:{status:'filled',symbol:'ETH/USD',side:'buy',filled_qty:1,filled_avg_price:10}}
 const sell={cashBefore:190,cashAfter:199.83,unitsAfter:0,receipt:{status:'filled',symbol:'ETHUSD',side:'sell',filled_qty:1,filled_avg_price:9.84}}
 assert.equal(ethTestCost([buy,sell]),.17)
 assert.equal(ethTestCost([buy,{...sell,cashBefore:195}]),null)
 assert.equal(ethTestCost([buy,{...sell,unitsAfter:1}]),null)
 assert.equal(ethTestCost([buy]),null)
 assert.equal(ethTestCost([]),null)
})
