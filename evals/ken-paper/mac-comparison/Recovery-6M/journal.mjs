import assert from 'node:assert/strict'
import {validPlan} from '../Adaptive-6M/policy.mjs'

export function acceptPlan(row,plan,preview=false){
 assert(validPlan(plan)&&(!preview||plan.action==='hold'),'Inconsistent decision')
 Object.assign(row,{plan,reason:plan.reason,invalidation:plan.invalidation})
}
export const labels={preview:'Outside-hours review',hold:'Hold',simulated:'Simulated fill',blocked:'Blocked',paused:'Paused',interrupted:'Interrupted'}
// Preserve original evidence. A proposed trade on a failed write is not a fill.
export function recorded(row){
 const filled=row.status==='simulated'
 const valid=filled?validPlan(row.plan)&&row.plan.action==='target'&&!row.blocked?.length&&
  Array.isArray(row.trades)&&row.trades.length&&row.trades.every(t=>['buy','sell'].includes(t.side)&&t.qty>0&&Number.isFinite(t.qty)&&t.price>0&&Number.isFinite(t.price)&&!t.refused):
  !row.trades?.length&&(!['preview','hold'].includes(row.status)||validPlan(row.plan)&&
   (row.status!=='preview'||row.plan.action==='hold'))
 if(valid&&Object.hasOwn(labels,row.status))return row
 return {id:row.id,at:row.at,completed:row.completed,status:'blocked',inconsistent:true,
  reason:'Inconsistent decision record. Verify the original ledger before relying on it.'}
}
export const recentPlans=s=>s.history.map(recorded).filter(h=>h.plan&&['preview','hold','simulated'].includes(h.status)).slice(-2)
