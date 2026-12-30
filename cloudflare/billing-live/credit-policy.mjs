// One entry per published offer version. Purchase terms are copied onto each order.
export const creditPolicy=Object.freeze({
  version:'extra-v1',months:12,aiShareBps:8000,autoReload:false,
  amounts:Object.freeze([500,1000,2000]),currency:'USD',
});
export function expiresAt(paidAt,months=creditPolicy.months){
  if(!Number.isSafeInteger(paidAt)||paidAt<=0||!Number.isInteger(months)||months<1||months>120)throw Error('invalid_term');
  const d=new Date(paidAt),day=d.getUTCDate();
  d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);
  const last=new Date(d);last.setUTCMonth(last.getUTCMonth()+1,0);
  d.setUTCDate(Math.min(day,last.getUTCDate()));
  if(!Number.isSafeInteger(d.getTime()))throw Error('date');
  return d.getTime();
}
export function quote(cents,at,policy=creditPolicy){
 const {version,months,aiShareBps,amounts,currency}=policy;
 if(!amounts.includes(cents)||!Number.isSafeInteger(cents)||cents<100||!Number.isSafeInteger(aiShareBps)||
   aiShareBps<=0||aiShareBps>10000||!Number.isSafeInteger(cents*aiShareBps)||currency!=='USD'||policy.autoReload!==false)throw Error('invalid_offer');
 return Object.freeze({version,months,amount:cents,currency,credits:cents*aiShareBps,estimatedExpiry:expiresAt(at,months)});
}
