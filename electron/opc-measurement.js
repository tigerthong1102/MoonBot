// A readback of recorded metrics cannot replace a decision. Preserve an
// unsuccessful newer question so the owner cannot accept a stale suggestion.
export function latestAdviceTurn(job) {
  if (!job?.direct || !job.advisory) return 0;
  return (job.room??[]).findLastIndex(turn=>!turn.fact)+1;
}

export function needsClarification(job) {
  const turn=latestAdviceTurn(job);
  return (turn?job.room[turn-1]:job.summary)?.needsClarification===true;
}

export function reportedOutcome(row) {
  if (!row) return;
  const {metric,actual,target,gap,reach}=row;
  return {metric,actual,target,gap,reported:true,...(reach===undefined?{}:{reach})};
}

export function validReach(metric,actual,reach) {
  return reach===undefined || (metric==="leads" && Number.isSafeInteger(reach) && reach>=0 && reach>=actual);
}

export function needsReach(measurement) {
  return measurement?.metric==="leads" && measurement.actual===0 && !measurement.reach;
}

export function measurementSummary(row,t,locale) {
  const observed=t("kenGoal."+row.metric)+" · "+row.actual;
  if (row.metric!=="leads") return observed+"/"+row.target;
  const count=observed+" · "+t("kenGoal.target")+" "+row.target;
  if (row.reach===undefined) return count+" · "+t("kenGoal.unknownReach");
  const reach=t("kenGoal.reached")+" "+row.reach;
  if (!row.reach) return count+" · "+reach;
  const ratio=row.actual/row.reach;
  const format=new Intl.NumberFormat(locale==="vi"?"vi-VN":"en-US",{style:"percent",maximumSignificantDigits:3});
  const rate=ratio<1 && format.format(ratio)===format.format(1)?"<"+format.format(1):format.format(ratio);
  return count+" · "+reach+" · "+t("kenGoal.leadRate")+" "+rate;
}
