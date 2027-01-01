import {json} from './access.mjs';

export const creditRevision = 'extra-v2';
const unavailable = () => json({error:'credit_unavailable'},503);
const conflict = () => json({error:'changed'},409);
const isScope = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const isAmount = n => Number.isSafeInteger(n) && n >= 1000 && Number.isSafeInteger(n * 8000);

export async function creditCustomer(env, user, account, action, body, waiting, beforeMutation) {
  if (user.emailVerified !== true || !['session','checkout'].includes(action) ||
      !isAmount(body.cents) || ['plan','monthly','invoiceScope','action'].some(k => Object.hasOwn(body,k))) {
    return json({error:'invalid_credit'},422);
  }
  const {kind,stub,servicingOnly} = account;
  const base = {email:user.email,revision:creditRevision,cents:body.cents,offer:false,active:false};
  const connected = kind==='subscription' && !!stub && !!env.MONTHLY_CONFIG;
  if (action==='session') {
    if (!connected || servicingOnly) return json({...base,review:!!servicingOnly});
    try {
      const state = await stub.creditStatus(user,body.cents);
      if (state?.retryAfter>0) return waiting(state.retryAfter);
      if (state?.revision!==creditRevision) return unavailable();
      const {active,pending,review,available,lots,creditScope} = state;
      const offer = env.MONTHLY_CREDITS==='open' && active===true && isScope(creditScope) && state.offer===true && !pending && !review;
      const purchases = Array.isArray(lots) ? lots.filter(l => Number.isSafeInteger(l?.end) &&
        Number.isFinite(l?.percent) && l.percent>=0 && l.percent<=100)
        .map(({end,percent,belowBasisPoint})=>({end,percent,
          ...(percent===0 && belowBasisPoint===true && {belowBasisPoint:true})})) : [];
      const resume=env.MONTHLY_CREDITS==='open' && pending===true && !review && active===true &&
        state.resume===true && isScope(creditScope) && isAmount(state.resumeCents);
      return json({...base,...((offer||resume)&&{creditScope}),...(resume&&{resume:true,resumeCents:state.resumeCents}),offer,active:active===true,pending:!!pending,review:!!review,available:available===true,lots:purchases});
    } catch { return unavailable(); }
  }
  if(Object.hasOwn(body,'resume') && body.resume!==true)return conflict();
  if (!connected || servicingOnly || env.MONTHLY_CREDITS!=='open' || body.revision!==creditRevision ||
      body.agree!==true || !isScope(body.creditScope) || body.email!==user.email || typeof body.request!=='string' ||
      !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(body.request)) return conflict();
  try {
    // Entitlement, product, money and open orders are checked together inside the owning ledger.
    const {agree,cents,email,request,revision,creditScope}=body;
    if(beforeMutation&&!await beforeMutation())return json({error:'expired'},401);
    const result=await stub.creditCheckout(user,{agree,cents,email,request,revision,creditScope,...(body.resume===true&&{resume:true})});
    if(result?.retryAfter>0)return waiting(result.retryAfter);
    if(typeof result?.url!=='string'||!/^https:\/\/checkout\.dodopayments\.com\/session\/cks_[\w-]+$/.test(result.url))return unavailable();
    return json({url:result.url});
  } catch { return unavailable(); }
}
