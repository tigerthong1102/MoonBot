import {displayText} from './english.mjs'
import {coverage,observe,readMeter} from './freshness.mjs'
import {key,check,gaps} from './fund.mjs'
import {inWindow,utc} from '../Paper-6M-runtime-806269f174/monitor/engine.mjs'
const n=(v,d=2)=>v==null?'—':v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d})
const vn=t=>new Date(t+25200000).toISOString().slice(0,19).replace('T',' ')
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
import {labels,recorded} from './journal.mjs'
import {incompleteReview} from '../Adaptive-6M/status.mjs'
export function snapshot(c,now,out){
 const s=c.store.get(key),b=s.book,o=s.opening
 check(c,s)
 const {calls,meterBytes,summary:{ai,knownAI,unpriced,missingMeter}}=readMeter(c.store.root,s.history,undefined,now)
 const equity=coverage(c.kind,s,now)
 const periods=out?observe(out,c.kind,s,now,equity.missing):{period1:null,period7:null}
 const history=s.history.map(h=>recorded(h,now))
 const last=history.at(-1),lastFill=history.findLast(h=>h.trades?.length)
 const issue=incompleteReview(last,calls,now)
 const inconsistent=history.some(h=>h.inconsistent)
 const end=utc(now)>(c.end??c.seed.end),active=c.active?c.active(now):inWindow(c.seed,now)
 const stale=active&&(!Number.isFinite(s.marked)||now<s.marked||now-s.marked>120000)
 const state=end?'Ended':b.stopped?'Risk stop':c.owner().paused?'Paused by owner':equity.missing?'Missing US session':!active?'Market closed':stale?'Waiting for fresh quotes':b.frozen?'Exposure increases blocked':'Monitoring'
 const positions=Object.entries(b.positions).map(([k,v])=>({k,qty:v,price:s.prices[k],weight:100*v*s.prices[k]/b.nav,value:v*s.prices[k],pnl:v*s.prices[k]-s.basisBySymbol[k]}))
 const total=b.nav-o.originalUSD,delta=b.nav-o.nav
 return {...periods,equity,stale,inconsistent,missingMeter,holdDD:s.hold.maxDrawdown,knownAI,unpriced,kind:c.kind,title:({us:"US stocks",crypto:"Crypto",mixed:"Mixed portfolio",tokens:"Tokenized stocks"})[c.kind],opening:o,asOf:s.marked,source:s.source,state,checks:s.checks,pending:s.pending?.id,alerts:c.alerts??{},gaps:gaps(c,s),
  nav:b.nav,cash:b.cash,hold:s.hold.nav,edge:b.nav-s.hold.nav,delta,net:total,pct:total*100/o.originalUSD,required:100*(o.originalUSD/b.nav-1),
  realized:s.realized,income:s.income,fees:b.fees,impact:b.friction,dd:b.drawdown,maxDD:b.maxDrawdown,ai,afterAI:ai===null?null:total-ai,calls:calls.length,meterBytes,
  positions,records:s.history.length,fills:history.reduce((a,r)=>a+(r.trades?.length??0),0),last:last&&{at:last.completed,status:labels[last.status],reason:issue?.summary??displayText(last.reason),issue,reverse:last.status==='blocked'?undefined:displayText(last.invalidation)},
  lastFill:lastFill&&{at:lastFill.completed,trades:lastFill.trades.map(t=>({symbol:t.symbol,side:t.side,qty:t.qty}))}}
}
function dossiers(c){
 if(!c.store.has('researchLatest.json'))return ''
 const {analysis:a,evidenceAt,completed}=c.store.get('researchLatest.json')
 const name={hold:'Hold',exit:'Review exit',consider:'Consider buying',reduce:'Trim',avoid:'Avoid'}
 const link='<a href="./'+c.kind+'/researchLatest.json">Original research</a>'
 const top='<h3>Independent research</h3><p>Data as of '+vn(evidenceAt)+' · Completed '+vn(completed)+' · '+link+'</p>'
 if(displayText(a.priority)!==a.priority)return top+'<p>Historical assessment. Open the source for the complete reasoning.</p>'+a.positions.map(x=>'<p>'+esc(x.symbol)+(c.kind==='tokens'?'x':'')+' · '+esc(name[x.view])+'</p>').join('')
 return top+'<p>'+esc(a.priority)+'</p>'+a.positions.map(x=>'<details><summary>'+esc(x.symbol)+(c.kind==='tokens'?'x':'')+' · '+esc(name[x.view])+'</summary><p>'+esc(displayText(x.why))+'</p><p><b>Risk</b> · '+esc(displayText(x.risk))+'</p><p><b>Revisit when</b> · '+esc(displayText(x.revisit))+'</p></details>').join('')+
 '<p>'+a.work.map(t=>'<b>'+esc(displayText(t.desk))+'</b> · '+esc(displayText(t.question))).join('<br>')+'</p>'
}
function panel(c,r,at){
 const s=c.store.get(key)
 const history=s.history.slice(-15).reverse().map(h=>recorded(h,at)).map((h,i)=>{
  const text=h.inconsistent?'Check the evidence before relying on this entry.':h.status==='blocked'?'Balances unchanged. '+(h.blocked??[]).map(t=>t.reason??t.blocked).map(displayText).map(esc).join(', '):esc(displayText(h.plan?.invalidation))
  return '<details '+(i?'':'open')+'><summary>'+vn(h.completed)+' · '+esc(labels[h.status])+'</summary><p>'+esc(i===0?r.last.reason:displayText(h.reason))+'</p><p>'+text+'</p>'+
   (h.trades??[]).map(t=>'<p><b>'+(t.side==='buy'?'Buy ':'Sell ')+esc(t.symbol)+(r.kind==='tokens'?'x':'')+' · '+n(t.qty,8)+' × '+n(t.price,6)+' USD</b> · Fee '+n(t.fee)+' USD'+(t.partial?' · Remaining '+n(t.unfilled,8)+' unfilled':'')+'<br>'+esc(displayText(t.reason))+'</p>').join('')+
   (c.store.has(h.id+'_input.json')?'<a href="./'+r.kind+'/'+h.id+'_input.json">Inputs</a>'+['desk0','desk1','desk2','desk3','board0','board1','challenge0','challenge1','ceo'].filter(x=>c.store.has('strong-both_'+h.id+'_'+x+'.json')).map(x=>' · <a href="./'+r.kind+'/strong-both_'+h.id+'_'+x+'.json">'+x+'</a>').join(''):'')+'</details>'
 }).join('')

 const values=[[r.equity.missing||r.stale?'Provisional NAV':'Net asset value',r.nav],['P&L vs cost basis',r.net],['Since handover',r.delta],['Vs holding',r.edge],['Cash',r.cash],['Buy and hold',r.hold],['Max drawdown (%)',r.maxDD],['Hold drawdown (%)',r.holdDD],['Realized P&L',r.realized],['Dividends',r.income],['Trading fees',r.fees],['Price impact',r.impact],['AI cost equivalent',r.ai],['P&L after AI equivalent',r.afterAI]]
 return '<section><div class="top"><h2>'+esc(r.title)+'</h2><b>'+esc(r.state)+'</b></div><p>'+vn(r.asOf)+' · '+esc(displayText(r.source))+' · '+ (r.missingMeter?'Unknown':r.calls)+' AI calls · '+r.fills+' simulated fills</p>'+
  (r.equity.missing?'<p class="warn">US data missing for '+esc(r.equity.required)+'. Last confirmed session '+esc(r.equity.confirmed??'—')+'. NAV and comparisons are provisional.</p>':'')+
  (r.stale?'<p class="warn">Waiting for fresh quotes. Figures reflect the last valuation.</p>':'')+
  (r.inconsistent?'<p class="warn">Conflicting ledger entries excluded. Check the original receipts.</p>':'')+
  (r.missingMeter?'<p class="warn">Incomplete AI usage records. Known cost equivalent '+n(r.knownAI,6)+' USD. Total cost and net result after AI are unknown.</p>':'')+
  (r.unpriced?'<p>Known AI equivalent '+n(r.knownAI)+' USD. Missing usage or rates for '+r.unpriced+' calls.</p>':'')+
  '<p>Change in NAV over 24 hours · '+n(r.period1)+' USD &nbsp; 7 days · '+n(r.period7)+' USD. A dash indicates stale prices or no observation in the 10 minutes before the comparison point.</p>'+
  (Object.keys(r.alerts).length?'<p class="warn">Check data · '+esc(Object.keys(r.alerts).join(', '))+'</p>':'')+
  (r.gaps.length?'<p class="warn">No exposure increase · '+esc(r.gaps.join(', ').replace('cash','cash shortfall'))+'</p>':'')+(r.pending?'<p>Ken is reviewing the evidence.</p>':'')+
  '<div class="grid">'+values.map(([k,x])=>'<div>'+k+'<strong class="'+(x<0?'red':'')+'">'+n(x)+'</strong></div>').join('')+'</div><p>'+(r.required>0?'Gain needed to recover the cost basis before further costs · '+n(r.required)+'%':'NAV has reached the cost basis.')+'</p>'+
  '<h3>Holdings</h3><div class="scroll"><table><tr><th>Symbol</th><th>Units</th><th>Price</th><th>Weight</th><th>Value</th><th>Unrealized P&L</th></tr>'+
  r.positions.map(p=>'<tr><td>'+esc(p.k)+(c.kind==='tokens'?'x':'')+'</td><td>'+n(p.qty,r.kind==='us'?0:8)+'</td><td>'+n(p.price,r.kind==='us'?3:6)+'</td><td>'+n(p.weight)+'%</td><td>'+n(p.value)+'</td><td>'+n(p.pnl)+'</td></tr>').join('')+'</table></div>'+
  (!r.positions.length?'<p>No open positions.</p>':'')+dossiers(c)+'<h3>Latest decisions</h3>'+history+'<p><a href="./'+r.kind+'/handover.json">Handover</a> · <a href="./'+r.kind+'/ledger.json">Original decisions and reasons</a> · <a href="./'+r.kind+'/meter.ndjson">AI usage</a></p></section>'
}
export function publish(active,out,at){
 const rows=active.map(c=>snapshot(c,at,out))
 out.put('results.json',{mode:'simulation-only',at,rows})
 out.write('Status.html','<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><title>Ken · Portfolio recovery</title>'+'<style>*{box-sizing:border-box}body{font:16px/1.55 system-ui;background:#edf3f6;color:#183345;margin:auto;padding:22px;max-width:1000px;font-variant-numeric:tabular-nums}h1,h2,h3{line-height:1.2}section{padding:22px;background:white;border-radius:18px;margin:24px 0;box-shadow:0 4px 20px #1d45680a}a,summary,.top b{color:#08665e;font-weight:600}summary{cursor:pointer;padding:10px 0}details{padding:8px 0;border-top:1px solid #e2eaef}.top{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.grid div,.warn{background:#f1f6f8;border-radius:10px;padding:12px;font-size:14px}.warn{background:#fff3db;color:#844811}strong{display:block;font-size:20px}.red{color:#a52a38}.scroll{overflow:auto}table{font-size:14px;width:100%;border-collapse:collapse;white-space:nowrap}th,td{text-align:right;padding:8px;border-bottom:1px solid #e2eaef}td:first-child,th:first-child{text-align:left}@media(max-width:740px){body,section{padding:12px}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}strong{font-size:17px}}</style>'+'<main><b>KEN CEO &nbsp; / &nbsp; PAPER SIMULATION &nbsp; / &nbsp; USD</b><h1>Portfolio recovery</h1><p>Updated '+vn(at)+' UTC+7 · Snapshot only. Reload by '+vn(at+120000)+' UTC+7 to check freshness.</p><p>Each portfolio started with $50,000 in assets, no cash and a $55,555.56 cost basis. Each benchmark holds the original assets. NAV includes trading costs. AI estimates are separate from billing. Tokenized stocks are tracked separately.</p>'+active.map((c,i)=>panel(c,rows[i],at)).join('')+'</main></html>')
}
