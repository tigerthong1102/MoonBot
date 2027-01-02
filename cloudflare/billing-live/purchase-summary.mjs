export const purchaseSummary=String.raw`
function showPurchase(s,managing){
  if(invoice || !plan || s.review || s.management?.waiting || s.retryAfter>0)return;
  const target=tiers.find(x=>x.name.toLowerCase()===plan);
  if(!target)return;
  const money=value=>new Intl.NumberFormat(vi?'vi-VN':'en-US',{style:'currency',currency:'USD',currencyDisplay:'code'}).format(value/100);
  const heldPass=tiers.find(x=>x.name.toLowerCase()===s.plan);
  if(s.pass&&s.paid&&heldPass&&heldPass.cents<target.cents){
    el('description').textContent=t('Bạn đang dùng gói mua một lần. Kiểm tra lại sau khi giao dịch được xác minh.',
      'You have a one-time pass. Check again once payment verification is complete.');
    return;
  }
  const pass=s.priorPass;
  const from=tiers.find(x=>x.name.toLowerCase()===(pass?.plan||s.plan));
  const upgrade=from&&from.cents<target.cents&&
    ((s.paid&&!s.canPay)||(!s.paid&&!s.ready&&pass&&Number.isSafeInteger(pass.ends)&&pass.ends>Date.now()));
  // Allow a resumable pass upgrade to repeat its disclosure without
  // overriding the pending-payment warning or revealing the payment form.
  const resuming=s.pending&&s.canPay&&s.plan===plan&&s.monthly&&s.cents===target.cents&&pass&&upgrade;
  if(s.pending&&!resuming)return;
  const fresh=!s.paid&&!s.ready&&!pass;
  if(!fresh&&!upgrade)return;
  const details=el('summaryRows');
  const add=(label,value)=>{
    const row=document.createElement('div');
    const number=document.createElement('strong');
    number.textContent=money(value);
    row.append(label,number);
    details.append(row);
  };
  const waiting=t('Gói này tạm chưa nhận thanh toán. Bạn có thể kiểm tra lại sau.','Checkout is temporarily unavailable for this plan. Please check again later.');
  if(upgrade){
    heading.textContent=t('Nâng lên ','Upgrade to ')+'Startup AI '+target.name;
    visible('open',false);
    if(!resuming)el('state').textContent=t('Gói hiện tại · ','Current plan · ')+from.name;
  }
  visible('cost',true);
  visible('cycle',true);
  if(upgrade&&!pass){
    const e=s.estimate;
    const valid=e&&e.target===plan&&e.from===s.plan&&e.list===target.cents&&
      Number.isSafeInteger(e.credit)&&e.credit>=0&&e.credit<=from.cents&&
      Number.isSafeInteger(e.amount)&&e.amount>0&&e.amount+e.credit===e.list;
    if(valid){
      add(t('Giá gói mới','New monthly plan'),e.list);
      add(t('Khấu trừ từ ','Unused credit from ')+from.name,e.credit?-e.credit:0);
      add(t('Tạm tính trước thuế','Estimated subtotal'),e.amount);
      visible('summaryRows',true);
      visible('cost',false);
      visible('cycle',false);
    }
    el('description').textContent=t('Kỳ mới bắt đầu khi thanh toán thành công. Khoản khấu trừ dựa trên thời gian và hạn mức còn lại của ','Your new month starts after payment. The credit reflects the time and allowance left on ')+from.name+'.';
    if(!managing)el('state').textContent+=' · '+t('Tạm thời chưa thể xác nhận nâng gói. Gói hiện tại vẫn được giữ nguyên.','Upgrade confirmation is temporarily unavailable. Your current plan is unchanged.');
    return;
  }
  el('cost').textContent=money(target.cents);
  el('cycle').textContent=t('Thanh toán lần đầu trước thuế','First payment before tax');
  const renew=t('Sau đó tự gia hạn với giá ','Then renews at ')+money(target.cents)+t('/tháng trước thuế cho đến khi huỷ.',' per month before tax until cancelled.');
  el('description').textContent=(pass?
    from.name+t(' là gói mua một lần, không có phí thuê bao để khấu trừ. Gói mới thay thế ',' is a one-time pass with no subscription fee to credit. The new plan replaces ')+from.name+t(' khi thanh toán thành công. ',' after payment. '):
    t('Hạn mức đặt lại mỗi 7 ngày. ','Your allowance resets every 7 days. '))+renew;
  if(!s.canPay)el('state').textContent=waiting;
}
`;
