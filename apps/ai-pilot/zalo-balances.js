// Snapshot of the active shift only. Debt collections on closed shifts belong in the period report.
export function shiftBalances(orders){
  const b={completed:0,gross:0,received:0,advances:0,cod:0,refund:0};
  for(const o of orders){
    const cash=(o.paid || 0)+(o.settled || 0);
    if(o.phase==="done"){
      b.completed++;b.gross+=o.total;b.received+=cash;
    }else if(o.phase==="cancelled"){
      if(!o.refunded)b.refund+=cash;
    }else{
      b.advances+=cash;
      if(o.phase==="shipping" && !o.pickup && !o.hold)b.cod+=o.total-cash;
    }
  }
  return {...b,due:b.gross-b.received};
}
