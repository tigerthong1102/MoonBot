import {dodoHoldEvent} from '../../apps/ai-pilot/commercial/dodo.mjs';
import {digest} from '../../apps/ai-pilot/ledger.mjs';
import {creditPolicy,quote,expiresAt} from './credit-policy.mjs';

function check(ok,code='credit_review'){if(!ok)throw Error(code)}
// The extra ledger must never contain subscription grants. Only a trusted server
// may supply identity, provider, remaining weekly allowance and policy.
export function creditLedger(ledger,{api,products,policy=creditPolicy,now=()=>Date.now()}){
  const db=ledger.db,get=(sql,...a)=>db.prepare(sql).get(...a),run=(sql,...a)=>db.prepare(sql).run(...a);
  check(api.environment==='sandbox','test_only');
  const binding=digest(JSON.stringify([api.environment,api.businessId]));
  ledger.tx(()=>{
    check(!get("SELECT 1 FROM sqlite_master WHERE name='ai_contracts'")&&!get("SELECT 1 FROM orders WHERE sku!='topup'"),'dedicated_ledger');
    db.exec(`
      CREATE TABLE IF NOT EXISTS prepaid_config(id INTEGER PRIMARY KEY CHECK(id=1),binding TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prepaid_terms(
        orderId TEXT PRIMARY KEY REFERENCES orders(id),product TEXT NOT NULL,mail TEXT NOT NULL,
        months INTEGER NOT NULL,approved INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS prepaid_notices(
        paymentId TEXT PRIMARY KEY,observed INTEGER NOT NULL,held INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS prepaid_confirmations(
        orderId TEXT PRIMARY KEY REFERENCES orders(id),paymentId TEXT NOT NULL UNIQUE);
      CREATE UNIQUE INDEX IF NOT EXISTS prepaid_once ON grants(orderId);
      CREATE UNIQUE INDEX IF NOT EXISTS prepaid_pending ON orders(owner) WHERE state='pending';
    `);
    if(!get("SELECT 1 FROM pragma_table_info('prepaid_notices') WHERE name='orderRef'"))
      db.exec('ALTER TABLE prepaid_notices ADD COLUMN orderRef TEXT');
    run("INSERT OR IGNORE INTO prepaid_config VALUES(1,?)",binding);
    check(get("SELECT binding FROM prepaid_config").binding===binding,'merchant_mismatch');
  });
  const order=id=>get('SELECT o.*,t.product,t.mail,t.months,t.approved FROM orders o JOIN prepaid_terms t ON o.id=t.orderId WHERE o.id=?',id);
  const mailHash=email=>digest(email.trim().toLowerCase());
  const pending=new Set();
  // A missing callback, a failed payment or a provider error is not proof
  // that nobody is paying. Require the provider to confirm an unused session.
  const staleAfter=25*3600000;
  function expireUnused(o,session){
    if(o.state!=='pending'||!o.session||session.id!==o.session||
       session.payment_id!==null||session.payment_status!==null||
       !(now()-Math.max(o.created,Date.parse(session.created_at))>=staleAfter))return false;
    return run(`UPDATE orders SET state='expired'
      WHERE id=? AND owner=? AND state='pending' AND session=?
      AND NOT EXISTS (SELECT 1 FROM grants WHERE orderId=?)
      AND NOT EXISTS (SELECT 1 FROM prepaid_notices
        WHERE orderRef=orders.id OR (orderRef IS NULL AND observed>=orders.created))
      AND NOT EXISTS (SELECT 1 FROM prepaid_confirmations WHERE orderId=?)`,o.id,o.owner,o.session,o.id,o.id).changes===1;
  }
  function suspend(o,pid){
    const payment='dodo:'+pid;
    run("INSERT OR IGNORE INTO reversals VALUES(?,?,?)",'review:'+payment,payment,o.amount);
    run("UPDATE orders SET state='review' WHERE id=?",o.id);
  }
  function confirmPayment(id,pid){
    // The checkout read model may lag the signed success event. Remember the
    // verified payment even if the next GET fails, but never grant on it alone.
    return ledger.tx(()=>{
      run("INSERT OR IGNORE INTO prepaid_confirmations VALUES(?,?)",id,pid);
      check(get("SELECT paymentId FROM prepaid_confirmations WHERE orderId=?",id)?.paymentId===pid,'payment_conflict');
      const notice=get('SELECT held FROM prepaid_notices WHERE paymentId=?',pid);
      if(notice?.held)suspend(order(id),pid);
      if(notice)run('DELETE FROM prepaid_notices WHERE paymentId=?',pid);
      return !!notice?.held;
    });
  }
  function notePayment(pid,hold,data){
    return ledger.tx(()=>{
      const bound=get(`SELECT orderId FROM prepaid_confirmations WHERE paymentId=?
        UNION SELECT orderId FROM grants WHERE payment=?`,pid,'dodo:'+pid);
      if(bound){
        if(hold)suspend(order(bound.orderId),pid);
        return hold;
      }
      // Signed checkout hints can narrow a hold, but only a verified receipt can authorize credit.
      const meta=data.metadata,session=data.checkout_session_id;
      const ref=meta?.kind==='extra'&&typeof meta.order==='string'&&typeof session==='string'&&
        session&&order(meta.order)?.session===session?meta.order:null;
      run(`INSERT INTO prepaid_notices(paymentId,observed,held,orderRef) VALUES(?,?,?,?)
        ON CONFLICT(paymentId) DO UPDATE SET held=max(held,excluded.held),
        orderRef=coalesce(orderRef,excluded.orderRef)`,pid,now(),Number(hold),ref);
      return false;
    });
  }
  async function checkout({user,amount,request,revision,consent}){
    check(user?.emailVerified===true&&consent===true&&revision===policy.version&&/^[a-zA-Z0-9_-]{1,128}$/.test(user.id)&&
      /^[A-Za-z0-9_-]{16,72}$/.test(request),'authorization');
    const owner=user.id,id='extra_'+digest(JSON.stringify([owner,request]));
    check(!pending.has(owner),'pending');
    pending.add(owner);
    try{
      const offer=quote(amount,now(),policy),product=products[amount];
      const p=await api.product(product);
      check(p.business_id===api.businessId&&p.product_id===product&&p.is_recurring===false&&!p.is_archived&&p.metadata?.kind==='extra'&&
        p.metadata?.version===revision&&p.price?.type==='one_time_price'&&p.price.price===amount&&p.price.currency==='USD'&&
        !p.price.pay_what_you_want&&!p.price.tax_inclusive&&!p.price.purchasing_power_parity&&!p.price.discount,'product');
      const previous=get("SELECT * FROM orders WHERE owner=? AND state='pending'",owner);
      if(previous?.session && previous.id!==id && now()-previous.created>=staleAfter)
        expireUnused(previous,await api.checkoutStatus(previous.session));
      const row=ledger.tx(()=>{
        ledger.requireOpen(owner);
        if(!get('SELECT id FROM users WHERE id=?',owner))ledger.issue(owner);
        const existing=order(id);
        if(!existing){
          check(!get("SELECT id FROM orders WHERE owner=? AND state='pending'",owner),'pending');
          run("INSERT INTO orders(id,owner,sku,version,amount,currency,credits,created) VALUES(?,?,'topup',?,?,?,?,?)",id,owner,revision,amount,'USD',offer.credits,now());
          run("INSERT INTO prepaid_terms VALUES(?,?,?,?,?)",id,product,mailHash(user.email),offer.months,now());
        }
        const prior=existing??order(id);
        check(prior.state==='pending'&&prior.version===revision&&prior.amount===amount&&prior.product===product&&prior.mail===mailHash(user.email)&&
          prior.credits===offer.credits&&prior.months===offer.months&&now()-prior.created<23*3600000,'order_conflict');
        // The committed order is the dispatch intent. A missing response never authorizes a second POST.
        check(!existing||(prior.session&&prior.url),'pending');
        if(existing)check(!get("SELECT 1 FROM prepaid_confirmations WHERE orderId=?",id) &&
          !get("SELECT 1 FROM prepaid_notices WHERE orderRef=? OR (orderRef IS NULL AND observed>=?)",id,prior.created),'pending');
        return prior;
      });
      if(row.url)return {url:row.url,id};
      const session=await api.checkout({productId:product,email:user.email,metadata:{order:id,kind:'extra'},idempotencyKey:id,returnUrl:'https://startupbot.ai/billing/credits/test-return'});
      check(/^cks_[\w-]+$/.test(session.id)&&session.url==='https://test.checkout.dodopayments.com/session/'+session.id,'destination');
      check(run("UPDATE orders SET session=?,url=? WHERE id=? AND state='pending' AND session IS NULL",session.id,session.url,id).changes===1,'session_conflict');
      return {url:session.url,id};
    }finally{pending.delete(owner)}
  }
  async function reconcile(id,paymentId){
    const o=order(id);check(o?.session,'pending');
    const session=await api.checkoutStatus(o.session);
    if(session.payment_status!=='succeeded'){
      if(!paymentId && expireUnused(o,session))return {paid:false,expired:true};
      return {paid:false};
    }
    check(session.id===o.session&&session.payment_id&&(!paymentId||session.payment_id===paymentId),'session_mismatch');
    confirmPayment(id,session.payment_id);
    const p=await api.payment(session.payment_id);
    const cart=p.product_cart?.[0],tax=p.tax??0;
    check(p.status==='succeeded'&&p.payment_id===session.payment_id&&p.business_id===api.businessId&&
      p.checkout_session_id===o.session&&p.metadata?.order===o.id&&p.metadata.kind==='extra'&&
      p.customer?.email&&mailHash(p.customer.email)===o.mail&&p.currency==='USD'&&Number.isSafeInteger(tax)&&tax>=0&&
      Number.isSafeInteger(p.total_amount)&&p.total_amount-tax===o.amount&&!p.charge_type&&!p.subscription_id&&!p.subscription_ids?.length&&
      !p.includes_usage&&!p.is_update_payment_method&&p.product_cart?.length===1&&cart.product_id===o.product&&cart.quantity===1&&!cart.addons?.length,
      'receipt_mismatch');
    const receipt='dodo:'+p.payment_id,grant='lot_'+digest(o.id);
    // A refund or dispute suspends this lot for manual review. A later
    // delayed success cannot undo a previously recorded suspension.
    if(p.refunds?.length!==0||p.disputes?.length!==0||p.refund_status){
      ledger.tx(()=>suspend(o,p.payment_id));
      return {paid:false,review:true};
    }
    check(order(id).state!=='review','suspended');
    const known=get('SELECT * FROM grants WHERE orderId=?',id);
    const start=known?.start??now(),end=expiresAt(start,o.months);
    check(!known||(known.payment===receipt&&known.end===end&&known.owner===o.owner&&known.credits===o.credits),'payment_conflict');
    ledger.grant(o,{payment:receipt,id:grant,start,end});
    return {paid:true,expiresAt:end,credits:o.credits};
  }
  async function accept(bytes,headers){
    const ev=api.verify(bytes,headers);
    check(ev.type==='payment.succeeded'||dodoHoldEvent(ev.type),'event');
    const pid=ev.data.payment_id;
    check(typeof pid==='string'&&/^pay_[A-Za-z0-9_-]{1,124}$/.test(pid),'receipt');
    if(notePayment(pid,ev.type!=='payment.succeeded',ev.data))return {paid:false,review:true};
    const p=await api.payment(pid);
    check(p.payment_id===pid&&p.business_id===api.businessId,'receipt');
    if(p.metadata?.kind!=='extra'&&!get('SELECT 1 FROM orders WHERE session=? OR id=?',
      p.checkout_session_id??null,p.metadata?.order??null)){
      const subscription=typeof p.subscription_id==='string'&&/^sub_[A-Za-z0-9_-]{1,124}$/.test(p.subscription_id)&&
        ['new','renewal','plan_change'].includes(p.charge_type)&&!p.product_cart?.length;
      const otherCheckout=typeof p.metadata?.kind==='string'&&p.metadata.kind&&p.checkout_session_id&&p.metadata.order;
      if(subscription||otherCheckout)
        run('DELETE FROM prepaid_notices WHERE paymentId=? AND orderRef IS NULL',pid);
      return {paid:false};
    }
    check(p.metadata?.kind==='extra'&&p.metadata.order,'receipt');
    const o=order(p.metadata.order);
    check(o?.session&&o.session===p.checkout_session_id);
    const held=confirmPayment(o.id,pid);
    if(ev.type!=='payment.succeeded'||held)return {paid:false,review:true};
    return reconcile(p.metadata.order,pid);
  }
  function balance(owner,at=now()){
    const lots=ledger.balances(owner,at);
    return {available:Math.max(0,lots.reduce((n,l)=>n+l.available,0)),lots:lots.filter(l=>l.available>0)};
  }
  function reserve({owner,id,model,hold,fingerprint,usage}){
    const plan=usage(owner);
    check(plan?.active===true&&Number.isSafeInteger(plan.remaining)&&plan.remaining>=0,'plan_required');
    if(plan.remaining>0){
      ledger.assertRequestPayer(owner,id,'managed');
      const prior=get('SELECT fingerprint,state FROM requests WHERE owner=? AND id=?',owner,id);
      if(prior){
        check(prior.fingerprint===fingerprint,'request_conflict');
        check(prior.state==='retryable','request_'+prior.state);
      }
      return 'plan';
    }
    check(plan.extras===true,'extra_opt_in');
    ledger.reserve(owner,id,fingerprint,hold,model,null,null,now);
    return 'extra';
  }
  return {checkout,reconcile,accept,balance,reserve,settle:ledger.settle.bind(ledger)};
}
