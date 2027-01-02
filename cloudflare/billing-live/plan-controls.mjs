// Only the authenticated server decides which transition is available. A quote
// is not consent and a successful submission is not proof of a paid upgrade.
// Bundlers can inject external name helpers into Function.toString().
export const planControls=String.raw`const changes=(()=>{
  const future=n=>Number.isSafeInteger(n)&&n>Date.now()&&n<=8640000000000000;
  const cents=n=>Number.isSafeInteger(n)&&n>=0;
  const money=value=>new Intl.NumberFormat(vi?'vi-VN':'en-US',{style:'currency',currency:'USD',currencyDisplay:'code'}).format(value/100);
  const when=(value,timeStyle='short')=>new Date(value).toLocaleString(vi?'vi-VN':'en-US',{dateStyle:'medium',timeStyle});
  const title=id=>id[0].toUpperCase()+id.slice(1);
  const explanation=el('changeInfo'),button=el('reviewPlan'),form=el('confirmPlan');
  let current,offer,expiry,summary;
  let quoteWait,unlock;
  function deferQuote(seconds){
    quoteWait={email:current.email,until:Date.now()+seconds*1000,notice:waitText(seconds)};
  }
  const quoteDelay=()=>current?.management.action==='upgrade'&&current.email===quoteWait?.email?quoteWait.until-Date.now():0;
  // A refresh may replace the selection during a cooldown. Only unlock
  // the current button when due, never replay a quote or a confirmation.
  function syncButton(){
    clearTimeout(unlock);
    const delay=quoteDelay();
    button.disabled=busy||delay>0;
    el('applyChange').disabled=busy||form.hidden||!el('acceptChange').checked;
    if(delay>0){
      unlock=setTimeout(syncButton,Math.min(2147483647,delay));
      // A timer may wake early. Remember only the notice actually shown.
      if(!busy&&!el('note').textContent){
        quoteWait.notice=waitText(Math.ceil(delay/1000));
        msg(quoteWait.notice);
      }
    }else if(quoteWait&&Date.now()>=quoteWait.until){
      if(!busy&&current?.email===quoteWait.email&&current.management.action==='upgrade'&&!button.hidden&&
         el('note').textContent===quoteWait.notice)msg(t('Bạn có thể xem lại báo giá.','You can request a new quote.'));
      quoteWait=null;
    }
  }
  el('acceptChange').onchange=syncButton;
  function reset(restore=true){
    clearTimeout(expiry);
    if(restore&&summary)for(const [key,shown] of summary)visible(key,shown);
    summary=null;
    current=offer=null;
    visible('management',false);
    visible('confirmPlan',false);
    visible('reviewPlan',false);
    el('acceptChange').checked=false;
    explanation.textContent='';
  }
  const data=(s,m)=>({plan:m.target,email:s.email,cents:m.cents,revision:s.revision,scope:m.scope});
  const checkoutLink=url=>typeof url==='string'&&url.startsWith('https://checkout.dodopayments.com/')&&
    !/[\\\s]/.test(url)&&url.length<=4096;
  function show(session){
    reset();
    const m=session?.management;
    const selected=servicing?session?.plan:plan;
    if((invoice&&!servicing)||!m||!selected||!session.paid||session.canPay||session.pending||
       (session.review&&!['change','keep','cancel'].includes(m.action)))return;
    if(servicing&&(session.pass||session.autoRenew===false||!['cancel','keep'].includes(m.action)&&!m.waiting))return;
    if(session.retryAfter>0){
      visible('management',true);
      explanation.textContent=t('Kiểm tra lại sau ','Check again in ')+session.retryAfter+t(' giây.',' seconds.');
      return;
    }
    if(m.waiting){
      visible('management',true);
      if(!servicing&&session.ready===true&&!session.review&&checkoutLink(m.resumeUrl)&&future(m.expires)){
        current=session;
        visible('reviewPlan',true);
        button.textContent=t('Mở lại trang thanh toán','Resume checkout');
        explanation.textContent=t('Chưa hoàn tất nâng gói. Nếu đã trả tiền, hãy đợi xác nhận.',
          'Upgrade pending. If you already paid, wait for confirmation.');
        return;
      }
      explanation.textContent=t('Đang xác minh thay đổi. Đừng thanh toán lại.','Verifying the change. Please do not pay again.');
      return;
    }
    const expected=servicing?tiers.find(p=>p.name.toLowerCase()===selected)?.cents:Number(document.body.dataset.cents);
    if(typeof m.scope!=='string'||!m.scope.trim()||!session.email||!session.revision||typeof m.from!=='string'||!m.from||m.from!==session.plan||m.target!==selected||
       !cents(m.cents)||m.cents!==expected||!future(m.ends)||
       !['upgrade','change','keep','cancel'].includes(m.action)||(m.action==='keep'&&(typeof m.scheduled!=='string'||!m.scheduled)))return;
    current=session;
    visible('management',true);
    visible('reviewPlan',true);
    el('changeConsent').textContent=m.action==='upgrade'
      ? t('Tôi xác nhận nâng gói và thanh toán số tiền trên.','I confirm the upgrade and the amount due now.')
      : t('Tôi xác nhận thay đổi này. Hôm nay không thu tiền.','I confirm this change. Nothing is due today.');
    if(servicing)el('changeConsent').textContent+=t(' Thay đổi áp dụng cho ',' This change applies to ')+session.email+'.';
    const price=money(m.cents);
    const day=when(m.ends);
    const next=title(m.target);
    const prior=title(m.from);
    if(m.action==='upgrade'){
      explanation.textContent=t('Kiểm tra thuế và tổng tiền trước khi xác nhận.','Review tax and the final total before confirming.');
      button.textContent=t('Xem số tiền cần trả','Review amount due');
      el('applyChange').textContent=m.paymentLink?t('Tiếp tục đến Dodo','Continue to Dodo'):t('Xác nhận nâng gói','Confirm upgrade');
    }else if(m.action==='change'){
      explanation.textContent=t('Bạn giữ ','You keep ')+prior+t(' đến ',' until ')+day+
        t('. Hôm nay không thu tiền. Khi gia hạn, ','. Nothing is due now. On renewal, ')+next+
        t(' có giá ',' costs ')+price+t('/tháng trước thuế.',' per month before tax.');
      button.textContent=t('Hạ xuống ','Downgrade to ')+next;
      el('applyChange').textContent=t('Xác nhận hạ gói','Confirm downgrade');
    }else if(m.action==='keep'){
      explanation.textContent=t('Đang chờ đổi sang ','Scheduled to switch to ')+title(m.scheduled)+t(' vào ',' on ')+day+
        t('. Nếu giữ gói hiện tại, giá gia hạn là ','. Keeping your current plan renews it at ')+price+t('/tháng trước thuế.',' per month before tax.');
      explanation.textContent+=t(' Để ngừng gia hạn, sau bước này bạn cần xác nhận huỷ riêng.',
        ' To stop renewal, confirm cancellation separately after this step.');
      button.textContent=t('Giữ gói ','Keep ')+prior;
      el('applyChange').textContent=t('Xác nhận giữ gói','Confirm keeping plan');
    }else{
      explanation.textContent=session.review||(servicing&&!session.ready)
        ? t('Huỷ gia hạn để ngừng thu phí kỳ sau. Quyền sử dụng vẫn đang được kiểm tra.',
          'Cancel renewal to stop the next charge. Access remains under review.')
        : t('Nếu huỷ gia hạn, bạn vẫn dùng được ','If you cancel renewal, you keep ')+prior+t(' đến ',' until ')+day+'.';
      button.textContent=t('Huỷ gói','Cancel plan');
      el('applyChange').textContent=t('Xác nhận huỷ gia hạn','Confirm cancellation');
    }
  }
  function expire(s){
    show(s);
    msg(t('Báo giá đã hết hạn. Xem lại số tiền trước khi trả.','Quote expired. Review the new total before paying.'));
  }
  async function preview(){
    const s=current,m=s?.management;
    if(!m||button.hidden||quoteDelay()>0)return;
    if(m.waiting){
      await refresh();
      const live=current?.management;
      if(current?.email===s.email&&current.ready===true&&current.plan===s.plan&&live?.waiting&&
         live.resumeUrl===m.resumeUrl&&checkoutLink(live.resumeUrl)&&future(live.expires))
        location.assign(live.resumeUrl);
      return;
    }
    if(m.action==='upgrade'){
      const q=await api('manage',{...data(s,m),action:'quote'});
      if(current!==s||typeof q.quote!=='string'||!q.quote.trim()||!future(q.nextAt)||
         ![q.amount,q.credit,q.tax,q.total].every(cents)||!q.amount||
         q.amount+q.tax!==q.total||q.credit+q.amount!==m.cents||!Number.isSafeInteger(q.expiresAt)||
         q.expiresAt>=q.nextAt)throw Error('check_plan');
      if(!future(q.expiresAt))return expire(s);
      offer=q;
      expiry=setTimeout(()=>{if(offer===q)expire(s)},q.expiresAt-Date.now());
      const rows=[
        [t('Gói mới','New plan'),m.cents],[t('Khấu trừ gói cũ','Unused plan credit'),q.credit?-q.credit:0],
        [t('Thuế','Tax'),q.tax],[t('Trả ngay','Due now'),q.total]];
      explanation.replaceChildren();
      for(const [label,value] of rows){
        const row=explanation.ownerDocument.createElement('div');
        const amount=explanation.ownerDocument.createElement('strong');
        amount.textContent=money(value);
        row.append(label,amount);
        explanation.append(row);
      }
      const renewal=m.paymentLink?t('Dự kiến gia hạn vào ','Estimated renewal on '):t('Gia hạn vào ','Renews on ');
      explanation.append(renewal+when(q.nextAt)+t(' với giá ',' at ')+money(m.cents)+
        t('/tháng trước thuế. Báo giá có hiệu lực đến ',' per month before tax. Quote valid until ')+when(q.expiresAt,'medium')+'.');
      el('applyChange').textContent=(m.paymentLink?t('Đến Dodo · ','Continue to Dodo · '):t('Thanh toán ngay ','Pay now '))+money(q.total);
    }
    if(m.action==='upgrade'&&m.paymentLink){
      summary=['summaryRows','cost','cycle'].map(key=>[key,!el(key).hidden]);
      for(const [key] of summary)visible(key,false);
    }
    visible('reviewPlan',false);visible('confirmPlan',true);
    el('acceptChange').focus();
  }
  button.onclick=()=>act(preview);
  el('returnPlan').onclick=()=>{
    if(!current)return;
    show(current);
    if(!button.hidden)button.focus();
  };
  form.onsubmit=e=>{
    e.preventDefault();
    if(form.hidden||!el('acceptChange').checked||!current)return;
    act(async()=>{
      const s=current,m=s.management,q=offer;
      if(m.action==='upgrade'&&(!q||!future(q.expiresAt)))return expire(s);
      const redirect=m.action==='upgrade'&&m.paymentLink;
      reset(!redirect);
      if(redirect)msg(t('Đang mở Dodo · ','Opening Dodo · ')+money(q.total));
      if(m.action==='cancel'&&!servicing)el('description').textContent=renewalUnknown;
      const result=await api('manage',{...data(s,m),action:m.action,agree:true,...(q&&{quote:q.quote,total:q.total})});
      if(result.submitted!==true)throw Error('check_plan');
      if(m.action==='upgrade'&&m.paymentLink&&checkoutLink(result.url)){
        location.assign(result.url);
        return;
      }
      await refresh();
      msg(t('Đã gửi yêu cầu. Kiểm tra trạng thái trước khi thực hiện thêm thay đổi.',
        'Request submitted. Check your plan status before making another change.'));
    });
  };
  return {show,reset,deferQuote,syncButton,preview};
})();
`;
