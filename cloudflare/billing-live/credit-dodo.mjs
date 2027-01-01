import { createDodoApi } from '../../apps/ai-pilot/commercial/dodo-api.mjs';
import { digest } from '../../apps/ai-pilot/ledger-digest.mjs';
import { requireState as check } from '../../apps/ai-pilot/commercial/periods.mjs';

export function creditDodo(s,{verifier,product,env,dispatch,authorize}) {
  return {...verifier,creditCheckout:({amount,...input}) => {
    const checkout = createDodoApi({
      environment:'live',businessId:verifier.businessId,apiKey:env.DODO_RUNTIME,webhookSecret:env.DODO_SIGNING,
      fetchImpl(url,init) {
        const body = JSON.parse(init.body);
        const id = body.metadata.order;
        const item = body.product_cart?.[0];
        check(url === 'https://live.dodopayments.com/checkouts' && init.method === 'POST' &&
          body.metadata.kind === 'extra' && body.metadata.version === 'extra-v2' &&
          init.headers['Idempotency-Key'] === id && body.product_cart?.length === 1 &&
          item.product_id === product && item.quantity === 1 && !item.addons &&
          body.billing_currency === 'USD' && !body.discount_codes && !body.customer.customer_id &&
          body.feature_flags.allow_currency_selection === false && body.feature_flags.allow_customer_editing_email === false &&
          body.feature_flags.allow_discount_code === false && body.feature_flags.allow_tax_id === true &&
          body.return_url === 'https://app.startupbot.ai/billing/return','credit_cart');
        s.ledger.tx(() => {
          const row = s.get("SELECT * FROM credit_orders WHERE id=? AND state='pending' AND session IS NULL",id);
          check(row && row.product === product && row.revision === body.metadata.version &&
            row.mail === digest(body.customer.email.trim().toLowerCase()) && Number.isSafeInteger(amount) &&
            amount >= 1000 && row.cents === amount && row.credits === amount*8000,'credit_cart');
          authorize(row.owner);
          s.funding.requireCoverage('checkout');
          check(s.run('UPDATE credit_orders SET dispatched=? WHERE id=? AND dispatched IS NULL',Date.now(),id).changes,
            'credit_pending');
        });
        // Dodo locks a pay-what-you-want price only when the cart item specifies the amount in cents.
        item.amount = amount;
        return dispatch(url,{...init,body:JSON.stringify(body)});
      },
    });
    return checkout.checkout(input);
  }};
}
