import {displayText} from './english.mjs'
import {labels,recorded} from './journal.mjs'
import {coverage,changes,readMeter} from './freshness.mjs'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('./',import.meta.url))
const read=k=>JSON.parse(readFileSync(join(root,k),'utf8'))
read.meter=(kind,history,meterBytes,at)=>readMeter(join(root,kind),history,meterBytes,at).summary
const vn=t=>new Date(t+25200000).toISOString().slice(0,16).replace('T',' ')
const n=x=>Number.isFinite(x)?x.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—'
const clean=x=>typeof x==='string'&&x.length<=650&&!/(https?:|www\.|[\p{Cc}\u202a-\u202e\u2066-\u2069<>[\]]|sk-[a-z\d_-]{12,})/iu.test(x)?x.replace(/[|`*_]/g,' '):''
function validCosts(r,history,source,at){
 const {calls,unpriced,knownAI,ai,missingMeter=false}=r
 if(!Number.isSafeInteger(calls)||calls<0||!Number.isSafeInteger(unpriced)||unpriced<0||unpriced>calls)return false
 if(!Number.isFinite(knownAI)||knownAI<0||(calls===unpriced&&knownAI!==0)||typeof missingMeter!=='boolean')return false
 if(!calls&&!missingMeter&&history.some(x=>x.plan&&x.plan.source!=='eligibility'&&x.review!==false))return false
 if(ai!==(missingMeter||unpriced?null:knownAI))return false
 if(r.afterAI!==undefined&&r.afterAI!==(ai===null?null:r.net-ai))return false
 return !source.meter||Object.entries(source.meter(r.kind,history,r.meterBytes,at)).every(([k,v])=>r[k]===v)
}
export function recovering(now,source=read,since=now-72*3600000){
 try{
  const {mode,at,rows}=source('results.json')
  if(mode!=='simulation-only'||!(at<=now&&now-at<=90000)||![2,4].includes(rows.length)||!(rows.length===4?['us','crypto','mixed','tokens']:['us','crypto']).every(k=>rows.some(r=>r.kind===k)))throw Error()
  const out=[]
  for(const r of rows){
   const s=source(r.kind+'/ledger.json')
   if(!Number.isFinite(r.asOf)||r.asOf>now||r.asOf<0||s.marked!==r.asOf||s.book.nav!==r.nav||s.history.length!==r.records||s.hold.nav!==r.hold||s.book.cash!==r.cash||Math.abs(s.opening.originalUSD-50000/.9)>.001)throw Error()
   const history=s.history.map(h=>recorded(h,at))
   const totalFills=history.reduce((n,h)=>n+(h.trades?.length??0),0)
   // Legacy empty ledgers omitted these counters. Preserve event counts but do not attest to their costs.
   const noCounters=!totalFills&&s.book.fees===undefined&&s.book.friction===undefined&&r.fees===0&&r.impact===0
   if(!noCounters&&(s.book.fees!==r.fees||s.book.friction!==r.impact))throw Error()
   if((r.fills??0)!==totalFills)throw Error()
   const periodRows=history.filter(x=>x.completed<=now&&x.completed>since)
   const latest=periodRows.at(-1)
   const fills=periodRows.flatMap(x=>x.trades??[])
   const quotesFresh=!['Monitoring','Exposure increases blocked'].includes(r.state)||now-r.asOf<=120000
   if(![r.nav,r.delta,r.net,r.cash,r.edge,r.fees,r.impact,r.hold].every(Number.isFinite)||!quotesFresh||Math.abs(r.nav-r.hold-r.edge)>1e-5||Math.abs(r.nav-s.opening.originalUSD-r.net)>1e-5||Math.abs(r.nav-s.opening.nav-r.delta)>1e-5)throw Error()
   const equity=coverage(r.kind,s,now)
   const comparable=!r.stale&&!equity.missing&&r.equity?.missing===false&&now>=r.asOf&&now-r.asOf<=120000
   let periods={period1:null,period7:null}
   if(comparable&&(r.period1!=null||r.period7!=null)){
    const marks=source('marks-'+r.kind+'.json')
    if(marks?.seed!==s.opening.seed||marks.opening!==s.opening.at||!Array.isArray(marks.samples))throw Error()
    periods=changes(s,marks.samples,now,false)
    if(periods.period1!==r.period1||periods.period7!==r.period7)throw Error()
   }
   const inconsistent=noCounters||history.some(h=>h.inconsistent)
   const legacy=noCounters&&[r.calls,r.unpriced,r.knownAI,r.ai,r.afterAI,r.missingMeter].every(x=>x===undefined)
   if(!legacy&&!validCosts(r,s.history,source,at))throw Error()
   const missingMeter=legacy||!!r.missingMeter
   out.push({kind:r.kind,equity,inconsistent,missingMeter,knownAI:r.knownAI,unpriced:r.unpriced,...periods,asOf:vn(r.asOf),nav:r.nav,delta:r.delta,net:r.net,cash:r.cash,edge:r.edge,fees:noCounters?null:r.fees,impact:noCounters?null:r.impact,ai:missingMeter?null:r.ai,state:clean(r.state),warning:inconsistent||missingMeter||equity.missing||!!r.stale||Object.keys(r.alerts??{}).length>0||r.state==='Waiting for fresh quotes',pending:!!s.pending,
    when:latest?vn(latest.evidenceAt??latest.at):'',decisions:periodRows.length,blocked:periodRows.filter(x=>x.status==='blocked').length,action:latest?labels[latest.status]+(latest.status==='blocked'&&!latest.inconsistent&&latest===history.at(-1)&&r.last?.at===latest.completed&&r.last.issue?' · '+clean(r.last.issue.summary):''):'',reason:latest&&['preview','hold','simulated'].includes(latest.status)?clean(displayText(latest.plan?.reason)):'',changes:fills.map(t=>[t.side==='buy'?'buy':'sell',clean(t.symbol)+(r.kind==='tokens'?'x':'')]).map(x=>x.join(' ')).join(', ')})
  }
  return out
 }catch{return null}
}
export function lines(data,mode='report'){
 if(data===undefined)return []
 if(!data)return ['','⚠ Recovery portfolios · Records are stale or inconsistent. Verify them before drawing conclusions.']
 const s=['','**Portfolio recovery · Internal simulation, USD**','Each portfolio started with $50,000 of assets and a cost basis of $55,555.56. NAV includes trading costs. xStocks is a separate token comparison.',
  '| Portfolio | NAV | Since handover | Vs cost basis | Vs holding | Cash | AI equivalent |','|---|---:|---:|---:|---:|---:|---:|']
 const label=r=>({us:'US stocks',crypto:'Crypto',mixed:'Mixed portfolio',tokens:'xStocks 24/7'})[r.kind]
 for(const r of data)s.push('| '+label(r)+' | '+[r.nav,r.delta,r.net,r.edge,r.cash,r.ai].map(n).join(' | ')+' |')
 for(const r of data){
  s.push('','**'+label(r)+'** · '+r.state+' · '+r.asOf+' UTC+7'+(r.pending?' · Ken is reviewing':'')+(r.warning?' · ⚠ Check the feed or the worker':''),
   'This period · '+r.decisions+' records · '+r.blocked+' blocked · '+(r.changes||'no new fills')+(r.fees===null?'. Trading costs unavailable.':'. Cumulative trading fees and impact total '+n(r.fees+r.impact)+' USD.'))
  if(r.inconsistent)s.push('Inconsistent records excluded. Verify the original journal.')
  if(r.missingMeter)s.push('AI receipts incomplete. Known cost equivalent '+n(r.knownAI)+' USD. Total AI cost is unknown.')
  if(r.unpriced)s.push('Known AI equivalent '+n(r.knownAI)+' USD. Missing costs for '+r.unpriced+' calls.')
  if(r.equity?.missing)s.push('Missing US session '+r.equity.required+'. NAV and comparisons are provisional.')
  if(['report','close','daily'].includes(mode))s.push('NAV change over 24 hours and 7 days · '+n(r.period1)+' USD · '+n(r.period7)+' USD. A dash indicates insufficient evidence.')
  if(r.action)s.push(r.action+(r.reason?' · Ken’s assessment using evidence from '+r.when+' UTC+7, before execution\n\n> '+r.reason:''))
 }
 s.push('','[Status · Holdings, decisions and evidence](<'+join(root,'Status.html')+'>)')
 return s
}
