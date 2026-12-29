import {isDeepStrictEqual} from 'node:util'
import {requiredDay,settledDay,outstandingDay,controlExecution,completeAt,timedPlan,ownEvidence,decidedAt,dailyDecidedAt} from './continuity.mjs'
import {firstDay} from './daily.mjs'
import {costs,missingReceipts} from '../Recovery-6M/freshness.mjs'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {arm,dir,readOnly,validPlan} from './policy.mjs'
const num=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('en-US',{maximumFractionDigits:d,minimumFractionDigits:d}):'—'
const time=ms=>new Date(ms).toLocaleString('en-US',{timeZone:'Asia/Ho_Chi_Minh',hourCycle:'h23'})
const safe=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function meter(db){
 const f=join(db.root,'meter.ndjson')
 if(!existsSync(f))return []
 return readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
}
function cost(list){
 const {ai,knownAI,unpriced}=costs(list)
 return {calls:list.length,usd:ai===null?null:+ai.toFixed(6),knownUSD:+knownAI.toFixed(6),unpriced,
 tokens:list.every(x=>Number.isFinite(x.usage?.input)&&Number.isFinite(x.usage?.output))?list.reduce((s,x)=>s+x.usage.input+x.usage.output,0):null}
}
export function incompleteReview(row,receipts,now){
 if(!row?.id||row.status!=='blocked'||row.plan)return
 const calls=receipts.filter(r=>r.day===row.id&&r.id===arm)
 const failed=calls.filter(r=>r.ok===false)
 if(!failed.length)return
 const phases={screen:'screening',desk:'department',board:'AI Council',challenge:'challenge',ceo:'Ken'}
 const stages=[...new Set(failed.map(x=>phases[String(x.stage).replace(/\d+$/,'')]??'review'))]
 const issues={'provider-limit':'Provider limit reached.','provider-auth':'Check the model connection.','provider-timeout':'Provider timed out.','provider-connection':'Provider disconnected.',
  'usage-missing':'Usage could not be verified.','model-mismatch':'Model receipt mismatch.',
  'reply-json':'Invalid JSON response.','reply-unaccepted':'Response not accepted or saved.',
  'tool-rejected':'Unexpected tool request.','early-exit':'Process exited early.','empty-reply':'No text returned.',
  'provider-incomplete':'Request incomplete.'}
 const seats=failed.map(x=>({
  seat:/^(screen|desk|board|challenge|ceo)\d*$/.test(x.stage)?x.stage:'review',
  failure:Object.hasOwn(issues,x.failure)?x.failure:'unknown',
  priced:Number.isFinite(x.apiEquivalentUSD)
 }))
 const causes=[...new Set(seats.map(s=>issues[s.failure]).filter(Boolean))]
 if(!causes.length&&Object.hasOwn(issues,row.error))causes.push(issues[row.error])
 const usage=cost(calls)
 const progress=['desk','board'].flatMap(group=>{
  const rows=calls.filter(r=>new RegExp('^'+group+'[0-9]+$').test(r.stage))
  return rows.length?[rows.filter(r=>r.ok===true).length+'/'+rows.length+(group==='desk'?' desks':' advisers')+' completed. ']:[]
 }).join('')
 const claim=row.panelRequestedAt
 const until=row.panelRequested&&Number.isFinite(claim)&&claim<=now&&claim+86400000>now?claim+86400000:null
 const summary=stages.join(', ')+' incomplete · '+failed.length+' of '+calls.length+' requests failed. '+progress+
  (causes.join(' ')||'Cause not recorded.')+' No CEO decision. No order. '+(usage.unpriced?usage.unpriced+' unpriced. ':'')+
  (usage.calls>usage.unpriced?'Known AI estimate USD '+num(usage.knownUSD,6)+'. ':'')+
  (until?'Automatic repeat challenge on hold until '+time(until)+' UTC+7. Fresh signals remain eligible for review.':'No automatic replay.')
 return {failed:failed.length,stages,seats,usage,until,summary}
}
function account(book,ai){
 return {nav:book.nav,cash:book.cash,positions:book.positions,fees:book.fees,friction:book.friction,maxDrawdown:book.maxDrawdown,frozen:!!book.frozen,stopped:!!book.stopped,ai}
}
// Legacy claims copied the control policy before reading the owner's version.
// Keep their signal coverage, never infer an independently verified decision.
const verifiedPolicy=r=>Number.isSafeInteger(r.version)&&r.version>=0&&r.version===r.controlVersion
export function pairedSignals(control,adaptive,start,now){
 const group=(list,key)=>{
  const index=new Map()
  for(const r of list){
   const t=r[key]
   index.set(t,index.has(t)?null:r)
  }
  return index
 }
 const source=control.filter(r=>r.at>=start)
 const left=group(source,'at'),right=group(adaptive.filter(r=>!r.signal?.ownRisk),'controlAt')
 const settled=r=>completeAt(r,now)
 const finished=r=>['skipped','interrupted'].includes(r.status)&&r.completed==null||
  ['hold','filled','simulated','blocked','skipped','interrupted'].includes(r.status)&&settled(r)
 let matched=0,bothDecided=0,bothHeld=0,bothBlocked=0,unverifiedVersion=0,unsettled=0,last
 for(const [at,x] of left){
  const y=right.get(at)
  if(!x||!y||!Number.isFinite(at)||!Number.isFinite(y.at)||!(y.at>=at&&y.at<=now)||!x.signal?.symbol||
    !Number.isFinite(x.signal.at)||x.signal.at>at||!isDeepStrictEqual(x.signal,y.signal))continue
  if(y.signal.ownRisk||y.controlVersion!=null&&y.controlVersion!==x.version||y.version!=null&&y.version!==x.version)continue
  // An observation is coverage only. Policy still needs a separate reading.
  const observed=x.signal.observationOnly===true&&['hold','blocked'].includes(x.status)&&y.status==='skipped'&&
   !x.plan&&!y.plan&&!x.trades?.length&&!y.trades?.length
  if(!verifiedPolicy(y))unverifiedVersion++
  matched++
  const execution=controlExecution(x)
  const refused=x.status==='hold'&&!x.signal.observationOnly&&execution.refusedOnly&&
   x.plan?.action==='target'&&validPlan(x.plan)&&timedPlan(x)
  const decided=['hold','filled'].includes(x.status)&&!execution.blocked&&
   (x.plan?validPlan(x.plan)&&(x.status!=='filled'||x.plan.action==='target'):x.status==='hold')
  if(!finished(x)||!finished(y)||x.signal.observationOnly&&!observed||x.status==='simulated'||y.status==='filled'||
    (['hold','filled'].includes(x.status)&&!decided&&!refused)||
    (['hold','simulated'].includes(y.status)&&!decidedAt(y,now))){unsettled++;continue}
  if(y===adaptive.at(-1))last=refused?{at,completed:x.completed,signal:x.signal,version:x.version,status:'blocked'}:x
  if(x.signal.observationOnly||!verifiedPolicy(y))continue
  if(decided&&decidedAt(y,now)){
   bothDecided++
   if(x.status==='hold'&&y.status==='hold')bothHeld++
  }else if(settled(x)&&settled(y)&&(x.status==='blocked'||refused)&&y.status==='blocked')bothBlocked++
 }
 return {last,counts:{unsettled,matched,bothDecided,bothHeld,bothBlocked,unverifiedVersion,
  unmatchedControl:source.length-matched,unmatchedAdaptive:adaptive.length-matched}}
}
function lines(c,now,feed){
 const {kind,store,src,live}=c,start=store.get('start.json'),d=store.get('daily.json'),v=store.get('intraday.json')
 const day=d.history.at(-1),signal=v.history.at(-1),original=live.get('ledger.json')
 const journal=src.has('journal.json')?src.get('journal.json'):null
 const initial=firstDay(kind)
 const controls=journal?.history.filter(r=>r.day>=initial)??[]
 const baseline=controls.at(-1)
 const within=x=>Number.isFinite(x.start)&&x.start>=start.at&&x.start<=now&&
  (x.ms==null||Number.isFinite(x.ms)&&x.ms>=0&&x.start+x.ms<=now)
 const calls=meter(store).filter(within),after=x=>within(x)&&x.id===arm
 const baseCosts=meter(src).filter(x=>after(x)&&/^\d{4}-\d{2}-\d{2}$/.test(x.day)&&/^(desk|board|challenge|ceo)/.test(x.stage))
 const required=requiredDay(kind,now)
 const missing=outstandingDay(kind,initial,day?.day,required)
 const key=missing&&missing<=required?'review_'+missing+'.json':null
 const attempt=key&&store.has(key)?store.get(key):null
 const failure=attempt?.status==='failed'&&attempt.day===missing&&attempt.started<=now&&
  (attempt.failedAt==null||attempt.failedAt<=now)
 const closed=settledDay(day,kind,required,now)&&settledDay(baseline,kind,required,now)
 // Net performance is cumulative. Checking only the latest closing pair
 // would hide corrections, duplicates and unmatched earlier sessions.
 // The closing entry wraps its account snapshot with execution details.
 const {trades:_trades,attempts:_attempts,...controlBook}=baseline?.accounts?.[arm]??{}
 const mismatch=(r,other)=>!other||r.day!==other.day||r.controlAt!==other.at||
  !(r.controlAt<=r.at&&r.at<=now)||!validPlan(r.plan)||!validPlan(r.controlPlan)||
  !r.control||!isDeepStrictEqual(r.control,other.accounts?.[arm])||
  !isDeepStrictEqual(r.controlPlan,other.intents?.[arm])||
  !settledDay(r,kind,r.day,now)||!settledDay(other,kind,r.day,now)||kind==='us'&&r.closed<other.closed
 const pending=start.firstDay!==initial||controls.length!==d.history.length||!!day&&(
  !isDeepStrictEqual(d.book,day.book)||!isDeepStrictEqual(journal?.books?.[arm],controlBook)||
  mismatch(day,baseline))||d.history.some((r,i)=>outstandingDay(kind,initial,d.history[i-1]?.day,r.day)!==r.day||
   controls[i]?.day!==r.day)
 // Revisions to a previous session invalidate the cumulative comparison,
 // but a separately matched current decision still belongs in the briefing.
 const historical=!pending&&d.history.some((r,i)=>i<d.history.length-1&&mismatch(r,controls[i]))
 const pair=pairedSignals(original.history,v.history,start.at,now)
 const modes=[
  ['daily',day?.control??{nav:50000,cash:50000,positions:{},fees:0,friction:0,maxDrawdown:0},d.book,day,baseCosts,calls.filter(x=>!x.day.startsWith('evt_'))],
  ['intraday',original.book,v.book,signal,meter(live).filter(after),calls.filter(x=>x.day.startsWith('evt_'))]]
 return modes.map(([mode,a,b,row,ac,bc])=>{
  const main=mode==='daily'
  const review=main&&failure?{id:missing,day:missing,status:'blocked',at:attempt.started,completed:attempt.failedAt,
   reason:'Daily review failed. No decision was settled.'}:row
  // Old journals can contain contradictory holds. Preserve actual fills, never display their proposal as a decision.
  const invalid=review&&((review.plan!=null&&!validPlan(review.plan))||
   !main&&['hold','simulated'].includes(review.status)&&(!validPlan(review.plan)||review.status==='simulated'&&review.plan.action!=='target'))
  const rejected=invalid||review?.status==='blocked'||!!review?.blocked?.length
  const blockers=review?.blocked?.map(t=>t.blocked??t.reason).filter(v=>typeof v==='string'&&v.trim())
  const reason=invalid?'Inconsistent plan. Review the original receipt.':rejected?(blockers?.join(', ')||(!review.plan&&review.reason)||'Execution blocked. Check the evidence, timing and risk limits.'):
   review?.plan?.reason??review?.reason
  const issue=incompleteReview(review,bc,now)
  const problem=({'23':'Market data timeout','quote-timeout':'Market data timeout','usage-limit':'Model usage limit',timeout:'Review timeout',ERR_ASSERTION:'Evidence or risk check failed'})[row?.error]
  const old=main?row?.controlPlan:pair.last
  const separate=r=>ownEvidence(r)&&completeAt(r,now)&&(decidedAt(r,now)||r.status==='blocked')
  const independent=!main&&row&&separate(row)
  // An observation is not a replacement for a completed independent risk decision.
  const risk=!main&&!independent?v.history.findLast(separate):undefined
  const wait=main?!!(failure||pending):!independent&&!!(original.history.at(-1)?.at>v.lastSignal||row&&!old)
  const divergence=main?historical:(pair.counts.unverifiedVersion>0||pair.counts.unsettled>0||pair.counts.unmatchedControl>0||pair.counts.unmatchedAdaptive>0)
  const gap=main ? !closed : kind==='us'&&(v.day!==required||original.day!==required)
  const stale=(b,state)=>Object.keys(b.positions).length>0&&(!Number.isFinite(state.marked)||state.marked>now||now-state.marked>90000)
  const quotes=main?null:feed
  const ownFresh=!!(independent||risk)&&quotes?.status!=='stale'&&!stale(b,v)&&(kind!=='us'||v.day===required)
  const unpriced=gap||quotes?.status==='stale'||(!main&&(stale(a,original)||stale(b,v)))
  function verifiedCost(root,history,receipts){
   const measured=cost(receipts)
   return missingReceipts(root,history,receipts,arm)?{...measured,usd:null,tokens:null,missingMeter:true}:measured
  }
  const controlRows=main?controls:original.history.filter(e=>e.at>=start.at&&e.at<=now)
  const A=account(a,verifiedCost(main?src.root:live.root,controlRows,ac))
  const B=account(b,verifiedCost(store.root,main?d.history:v.history,bc))
  const delta=wait||divergence||unpriced||!row?null:b.nav-a.nav
  // A report can only include the pair once the later decision completes.
  const finished=review?.closed??review?.completed??review?.at
  const stamp=main||independent?finished:Math.max(finished,old?.completed??old?.at)
  const showControl=!main&&old&&!old.signal.observationOnly&&verifiedPolicy(row)
  const controlRefused=main&&!wait&&controlExecution(row?.control).blocked
  const oldDecision=main?!wait&&!controlRefused:showControl&&['hold','filled'].includes(old.status)
  return {kind,mode,divergence,paired:main?undefined:pair.counts,required,gap,quotes,start:start.at,pending:wait,unpriced,asOf:finished??null,days:main?d.history.length:null,
   decisions:main?d.history.filter(r=>dailyDecidedAt(r,now)).length:v.history.filter(r=>decidedAt(r,now)).length,
   flagged:main?d.history.filter(r=>r.at<=now&&r.blocked?.length).length+Number(!!failure):v.history.filter(r=>r.at<=now&&(r.completed==null||completeAt(r,now))&&['skipped','interrupted','blocked'].includes(r.status)).length,
   benchmark:main?row?.benchmark:null,A,B,delta,deltaNetAI:delta!=null&&B.ai.usd!=null&&A.ai.usd!=null?delta-B.ai.usd+A.ai.usd:null,
   previousRisk:risk&&ownFresh?{
    stamp:risk.completed,independent:true,ownFresh:true,status:risk.status,
    reason:risk.status==='blocked'?incompleteReview(risk,bc,now)?.summary??'Risk review blocked. No fill.':risk.plan.reason,
    reverse:risk.status==='blocked'?undefined:risk.plan.invalidation,
   }:undefined,
   latest:review?{day:review.day,stamp,independent:independent||undefined,ownFresh:ownFresh||undefined,status:invalid?'invalid':review.signal?.observationOnly?'observed':review.status??(review.blocked?.length?'blocked':review.trades?.length?'simulated':'hold'),
    reason:issue?.summary??(review===row?problem:undefined)??reason,issue,reverse:rejected?undefined:review.plan?.invalidation,
    old:oldDecision?old?.reason:undefined,controlStatus:controlRefused?'blocked':showControl?old.status:undefined,eligible:invalid?undefined:review.eligible,
    trades:review.trades?.map(t=>[t.side,t.symbol,t.qty,t.price,t.fee]),blocked:blockers}:null}
 })
}
const kindName=k=>k==='us'?'US equities':'Crypto'
const modeName=m=>m==='daily'?'Daily':'Intraday'
const label=row=>kindName(row.kind)+' · '+modeName(row.mode)
const explanation=t=>!t?'No matching decision':/[À-žẠ-ỹƠơƯư]/u.test(t.replace(/[–—’“”×−]/gu,''))?'See the original entry in the ledger.':safe(t)
export function publish(active,output,pulse){
 const rows=active.flatMap(c=>lines(c,pulse.at,pulse.markets.find(m=>m.market===c.kind)?.quotes))
 output.put('results.json',{...pulse,rows})
 const cards=rows.map(r=>{
  const x=r.latest
  const table=[['NAV after costs',a=>num(a.nav)],['Cash',a=>num(a.cash)],['Trading fees',a=>num(a.fees)],['Price impact',a=>num(a.friction)],['Max drawdown',a=>num(a.maxDrawdown)+'%'],['AI calls',a=>a.ai.missingMeter?'—':a.ai.calls],['Tokens',a=>num(a.ai.tokens,0)],['AI estimate',a=>a.ai.missingMeter?(a.ai.calls>a.ai.unpriced?num(a.ai.knownUSD,4)+' known · incomplete':'Unknown'):num(a.ai.knownUSD,4)+(a.ai.unpriced?' + '+a.ai.unpriced+' unpriced':'')],['Holdings',a=>Object.keys(a.positions).join(', ')||'—']].map(([name,get])=>'<tr><th>'+name+'</th><td>'+safe(get(r.A))+'</td><td>'+safe(get(r.B))+'</td></tr>').join('')
  const q=r.quotes
  const coverage=!q?'':q.status==='closed'?'<p>Market closed</p>':
    '<p class="'+(q.status==='current'?'':'warn')+'">Fresh quotes · '+q.current+'/'+q.total+
    (q.status==='stale'?' · Data unavailable. No new market view.':q.status==='partial'?' · Partial coverage':'')+'</p>'
  const warning=r.gap?'Coverage gap. Required session '+r.required+'. Values below are historical.':r.pending?'Awaiting reconciliation.':r.divergence?'Unpaired or unsettled history. Cumulative comparison unavailable.':r.unpriced?'Stale prices.':r.B.frozen||r.B.stopped?'Capital limits active.':''
  const observation=r.kind+'/observations-'+new Date(pulse.at).toISOString().slice(0,10)+'.json'
  let screen=''
  const db=active.find(c=>c.kind===r.kind).store
  if(r.mode==='daily'&&db.has('last-screen.json')){
   const v=db.get('last-screen.json')
   if(/^screen-\d{4}-\d{2}-\d{2}\.json$/.test(v.key)&&db.has(v.key)){
    const b=db.get(v.key)
    const names=b.rows.filter(a=>a.controlTechnicalOnly||a.eligible).map(a=>a.symbol)
    screen='<p><a href="'+r.kind+'/'+v.key+'">Independent screen · '+safe(b.asOf)+'</a><br>Technical candidates · '+safe(names.join(', ')||'None')+'<br>Research only. No buy approval.</p>'
   }
  }
  const reason=x?'<p><b>'+safe(time(r.asOf))+' · '+safe(x.status)+'</b></p><h3>Adaptive review</h3><p>'+explanation(x.reason)+'</p>'+(x.reverse?'<p>'+explanation(x.reverse)+'</p>':'')+(x.eligible?'<p>Eligible assets · '+safe(x.eligible.join(', ')||'None')+'</p>':'')+(x.blocked?.length?'<p class="warn">'+explanation(x.blocked.join(', '))+'</p>':'')+'<details><summary>Original review</summary><p>'+explanation(x.old)+'</p></details>':'<p>Awaiting the first decision.</p>'
  return '<section><h2>'+label(r)+'</h2>'+coverage+'<p>'+r.decisions+' decisions · '+r.flagged+' blocked or skipped</p>'+
   (r.paired?'<p>Since start · '+r.paired.matched+' matched signals · '+r.paired.bothDecided+' paired decisions · '+r.paired.bothBlocked+' blocked on both sides · '+(r.paired.unmatchedControl+r.paired.unmatchedAdaptive)+' unmatched · '+r.paired.unsettled+' unsettled'+
    (r.paired.unverifiedVersion?' · '+r.paired.unverifiedVersion+' without policy version confirmation':'')+'</p>':'')+
   (warning?'<p class="warn">'+warning+'</p>':'')+
   '<table><thead><tr><th scope="col">Paper USD</th><th scope="col">Original</th><th scope="col">Adaptive</th></tr></thead>'+table+'</table><p><b>NAV difference '+num(r.delta)+'</b><br>After estimated AI costs '+num(r.deltaNetAI)+'</p>'+screen+reason+'<p><a href="'+r.kind+'/'+r.mode+'.json">Ledger</a>'+(existsSync(join(output.root,observation))?' · <a href="'+observation+'">Today’s price samples</a>':'')+'</p></section>'
 }).join('')
 const warning=pulse.markets.filter(x=>x.alert).map(x=>'<p class="warn">'+kindName(x.market)+' · '+safe(x.alert.stage)+' · '+time(x.alert.at)+'</p>').join('')
 const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><title>Ken · Status</title><style>body{background:#f2f5f7;color:#162a36;font:16px/1.5 system-ui;margin:4vw auto;width:94%;max-width:1080px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:20px}section{background:white;border:1px solid #d2dde1;border-radius:14px;padding:clamp(14px,3vw,26px);overflow-wrap:anywhere}h2,h3{margin:0}h3{font-size:16px}table{width:100%;font-variant-numeric:tabular-nums;border-collapse:collapse;font-size:clamp(13px,2vw,16px)}td,th{padding:6px 2px;border-bottom:1px solid #dfebed;text-align:right}th{font-weight:400;text-align:left}thead th:not(:first-child){text-align:right}thead,b,a,summary{color:#006358;font-weight:640}a,summary{cursor:pointer}.warn{color:#913c11}</style><header><h1>Ken · Status</h1><p>'+time(pulse.at)+' · UTC+7 · Ken, AI Twin and AI Council · Snapshot only. Reload by '+time(pulse.at+90000)+' UTC+7 to check freshness. $50,000 simulated per independent book. The adaptive strategy has no broker access for orders.</p>'+warning+'</header><main>'+cards+'</main><p>Daily comparisons share evidence and prices. Intraday prices may differ by observation time. NAV includes fees and price impact. AI amounts estimate decision costs separately. Gaps suppress comparisons.</p></html>'
 output.write('Status.html',html)
}
export function snapshot(now){
 const view=readOnly(dir)
 if(!view.has('results.json'))return null
 const s=view.get('results.json')
 return {...s,stale:now-s.at>90000||s.at-now>5000}
}
export function reportLines(s){
 if(!s)return []
 if(s.stale)return ['Comparison unavailable. Refresh the monitor.']
 const out=['','**Ken · Internal simulation**','| Book | Original USD | Adaptive USD | Difference |','|---|---:|---:|---:|']
 for(const r of s.rows)out.push('| '+label(r)+' | '+num(r.A.nav)+' | '+num(r.B.nav)+' | '+(r.gap?'Coverage gap':r.pending?'Pending':r.divergence?'Incomplete history':r.unpriced?'Stale':r.asOf?num(r.delta):'Awaiting data')+' |')
 for(const r of s.rows)if(r.paired)out.push(label(r)+' since start · '+r.paired.matched+' matched signals · '+r.paired.bothDecided+' paired decisions · '+r.paired.bothHeld+' paired holds · '+r.paired.bothBlocked+' both blocked'+(r.paired.unverifiedVersion?' · '+r.paired.unverifiedVersion+' without policy version confirmation':''))
 for(const r of s.rows)if(r.latest?.issue)out.push(label(r)+' · '+r.latest.issue.summary)
 const bc=s.rows.map(r=>r.B.ai)
 out.push('Adaptive AI · '+bc.reduce((s,v)=>s+v.calls,0)+' calls · '+(bc.some(v=>v.usd==null)?'Incomplete estimate':num(bc.reduce((s,v)=>s+v.usd,0),4)+' USD equivalent')+' · [Status]('+join(dir,'Status.html')+')')
 if(s.markets.some(m=>m.alert))out.push('Review outstanding alerts before comparing results.')
 return out
}
