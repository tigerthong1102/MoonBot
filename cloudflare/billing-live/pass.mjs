import {dodoHoldEvent} from '../../apps/ai-pilot/commercial/dodo.mjs';
import {digest} from '../../apps/ai-pilot/ledger.mjs';
const requireOK=(v,msg='payment_review')=>{if(!v)throw Error(msg)};
const duration=30*86400000;
export async function verifyPassOffer(api,product,pro){
  const p=await api.product(product);
  requireOK(p.business_id===api.businessId&&p.product_id===product&&p.is_recurring===false&&!p.is_archived&&
    p.price?.type==='one_time_price'&&p.price.price===50&&p.price.currency==='USD'&&p.price.tax_inclusive===!pro&&
    !p.price.discount&&!p.price.purchasing_power_parity&&!p.price.pay_what_you_want,'price_review');
}
export function oneTime(s,api,trial,invite){
  const amount=50,limit=400000;
  const pro=trial.plan==='pro', sku=pro?'pro':'plus',kind=pro?'pro50':'pass50';
  requireOK(trial.amount===amount&&trial.allowance===limit&&trial.mode==='pass');
  s.db.exec(`CREATE TABLE IF NOT EXISTS private_pass(
   id INTEGER PRIMARY KEY CHECK(id=1),orderId TEXT NOT NULL UNIQUE REFERENCES orders(id),
   product TEXT NOT NULL,session TEXT UNIQUE,payment TEXT UNIQUE,paidAt INTEGER,tax INTEGER);
   CREATE TABLE IF NOT EXISTS pass_holds(payment TEXT PRIMARY KEY,reason TEXT NOT NULL);`);
  const row=()=>s.get("SELECT * FROM private_pass WHERE id=1");
  const verify=()=>verifyPassOffer(api,trial.price,pro);
  async function checkout(id,email,plan,authorize,revision){
    requireOK(plan===sku&&digest(email.trim().toLowerCase())===invite);
    await authorize();
    const c=s.ledger.tx(()=>{
      const prior=row();
      requireOK(!prior||prior.session,"check_pending");
      const order=s.order(id,plan,revision);
      s.run('INSERT OR IGNORE INTO private_pass(id,orderId,product) VALUES(1,?,?)',order.orderId,trial.price);
      const pinned=row();
      requireOK(pinned.orderId===order.orderId&&pinned.product===trial.price&&!pinned.payment);
      return order;
    });
    if(c.url){
      const check=await api.checkoutStatus(row().session);
      requireOK(!check.payment_id&&check.payment_status==null,'check_pending');
      return c.url;
    }
    const session=await api.checkout({productId:trial.price,email,metadata:{order:c.orderId,kind},
      idempotencyKey:c.orderId,returnUrl:'https://startupbot.ai/billing/return'});
    await authorize();
    s.ledger.tx(()=>{
      requireOK(s.run('UPDATE private_pass SET session=? WHERE orderId=? AND session IS NULL',session.id,c.orderId).changes===1);
      requireOK(s.run("UPDATE orders SET url=? WHERE id=? AND owner=? AND state='pending' AND amount=50 AND credits=400000",
        session.url,c.orderId,id).changes===1);
      s.audit('pass_checkout',c.orderId,{amount});
    });
    return session.url;
  }
  function hold(payment,reason){
    s.ledger.tx(()=>{
      s.run('INSERT OR IGNORE INTO pass_holds VALUES(?,?)',payment,reason);
      s.run('UPDATE ai_periods SET frozen=1 WHERE grantId IN (SELECT id FROM grants WHERE payment=?)','dodo:'+payment);
    });
  }
  function accept(bytes,headers){
    const e=api.verify(bytes,headers);
    if(e.type!=='payment.succeeded' && !dodoHoldEvent(e.type))return;
    const pid=e.data.payment_id;
    requireOK(/^pay_[a-zA-Z0-9_-]+$/.test(pid));
    if(e.type!=='payment.succeeded')hold(pid,e.type);
    // Webhooks are wakeups only. Settlement requires fresh reads of both the saved Dodo session and its payment.
  }
  async function reconcile(owner){
    const pass=row();
    if(!pass?.session||pass.payment)return;
    const order=s.contract(owner);
    requireOK(order?.orderId===pass.orderId&&order.owner===owner&&order.state==='pending'&&!order.subscription);
    const session=await api.checkoutStatus(pass.session);
    if(session.payment_status!=='succeeded')return;
    const p=await api.payment(session.payment_id),cart=p.product_cart?.[0],tax=p.tax??0;
    requireOK(p.business_id===api.businessId&&p.status==='succeeded'&&p.payment_id===session.payment_id&&
      p.checkout_session_id===pass.session&&p.metadata?.order===pass.orderId&&p.metadata.kind===kind&&
      p.customer?.email&&digest(p.customer.email.toLowerCase().trim())===invite&&p.customer.customer_id&&
      p.currency==='USD'&&p.total_amount===amount+(pro?tax:0)&&Number.isSafeInteger(tax)&&tax>=0&&tax<amount&&
      !p.subscription_id&&!p.subscription_ids?.length&&!p.charge_type&&!p.includes_usage&&!p.is_update_payment_method&&
      p.product_cart?.length===1&&cart.product_id===pass.product&&cart.quantity===1&&!cart.addons?.length);
    if(p.refunds?.length!==0||p.disputes?.length!==0||p.refund_status)hold(p.payment_id,'payment_review');
    s.ledger.tx(()=>{
      if(row().payment){requireOK(row().payment===p.payment_id);return}
      s.ledger.requireOpen(owner);
      const start=Date.now(),end=start+duration,receipt='dodo:'+p.payment_id;
      const paused=s.get('SELECT 1 FROM pass_holds WHERE payment=?',p.payment_id)?1:0;
      requireOK(!s.get('SELECT id FROM grants')&&s.run('UPDATE private_pass SET payment=?,paidAt=?,tax=? WHERE id=1 AND payment IS NULL',p.payment_id,start,tax).changes===1);
      requireOK(s.run("UPDATE orders SET state='paid',session=?,url=NULL WHERE id=? AND owner=? AND amount=50 AND credits=400000 AND currency='USD' AND state='pending'",receipt,pass.orderId,owner).changes===1);
      requireOK(s.run("UPDATE ai_contracts SET renew=0,state='active',updated=? WHERE orderId=? AND owner=? AND subscription IS NULL AND state='pending'",start,pass.orderId,owner).changes===1);
      s.run('UPDATE ai_customers SET customer=? WHERE owner=?','dodo:'+p.customer.customer_id,owner);
      const gid=crypto.randomUUID();
      s.run('INSERT INTO grants(id,payment,owner,orderId,start,end,credits) VALUES(?,?,?,?,?,?,?)',gid,receipt,owner,pass.orderId,start,end,limit);
      s.run("INSERT INTO ai_periods(grantId,plan,frozen,tax) VALUES(?,?,?,?)",gid,sku,paused,tax);
      s.audit('one_time_grant',gid,{start,end,amount,tax,limit});
    });
  }
  return {verify,checkout,accept,reconcile};
}
