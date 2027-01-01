import {shopText as t,unitLabel} from "./zalo-language.js";
const money=n=>n.toLocaleString(t("vi-VN","en-US"))+" ₫";
export function editPreview(lines,fee,paid) {
  let total=fee;
  if(!lines.length || !Number.isSafeInteger(fee) || fee<0)return;
  for(const {product:p,count} of lines) {
    const scaled=Math.round(count*1000);
    const fractional=["kg","lít","m"].includes(p.unit);
    const maximum=["tờ","tem","tấm"].includes(p.unit)?5000:99;
    const amount=scaled*p.price;
    if(!Number.isSafeInteger(amount) || amount<=0 || amount%1000 || count>maximum || count>p.limit ||
        (fractional?scaled/1000!==count:!Number.isInteger(count)))return;
    total+=amount/1000;
  }
  if(!Number.isSafeInteger(total) || !Number.isSafeInteger(paid) || paid<0 || paid>total)return;
  return {total,remaining:total-paid};
}

export function retainShopForms(root,before,after,onlyAnswers=false){
  const focus=root.getRootNode().activeElement;
  const inputs=section=>[...section.querySelectorAll("input,select,textarea")].filter(el=>el.type!=="file" && (section.dataset.shopForm!=="answers" || el.parentElement===section));
  const drafts=[];
  for(const box of root.querySelectorAll("details[data-shop-form]")){
    const kind=box.dataset.shopForm;
    if(kind!=="answers" && (onlyAnswers || !box.open))continue;
    const source=s=>kind==="answers"?s.answers:kind==="seller"?s.seller:[s.shop,s.inventory?.enabled];
    if(JSON.stringify(source(before))!==JSON.stringify(source(after)))continue;
    drafts.push({kind,fields:inputs(box),open:box.open});
  }
  return ()=>{
    for(const box of root.querySelectorAll("details[data-shop-form]")){
      const draft=drafts.find(d=>d.kind===box.dataset.shopForm);
      const fields=draft?.fields;
      if(!fields)continue;
      const current=inputs(box);
      if(current.length!==fields.length || current.some((input,i)=>input.type!==fields[i].type))continue;
      box.open=draft.open;
      current.forEach((input,i)=>{
        const previous=fields[i];
        input.value=previous.value;
        if(previous!==focus)return;
        input.focus({preventScroll:true});
        if(previous.selectionStart!=null)input.setSelectionRange(previous.selectionStart,previous.selectionEnd);
      });
    }
  };
}

export function retainOrderDrafts(root,before,after){
  const drafts=new Map();
  const focused=root.getRootNode().activeElement;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const sameShop=["slot","thread","authority","phase","canManage"].every(key=>before[key]===after[key]);
  if(sameShop && before.orders && after.orders && same(before.shop,after.shop)){
    const previous=new Map(before.orders.map(o=>[o.id,o])),current=new Map(after.orders.map(o=>[o.id,o]));
    for(const card of root.querySelectorAll(".zalo-ticket[data-order]:not([data-stale])")){
      const id=card.dataset.order,order=current.get(id);
      if(!order || order.contactExpired || !same(order,previous.get(id)))continue;
      const parts=[];
      if(card.querySelector(".zalo-edit:not([hidden])"))parts.push(".zalo-edit",".zalo-pencil");
      if(card.querySelector("[data-slip][open]"))parts.push("[data-slip]");
      if(parts.length)drafts.set(id,parts.map(selector=>[selector,card.querySelector(selector)]));
    }
  }
  return ()=>{
    for(const card of root.querySelectorAll(".zalo-ticket[data-order]")){
      for(const [selector,draft] of drafts.get(card.dataset.order)??[]){
        if(draft)card.querySelector(selector)?.replaceWith(draft);
      }
    }
    if(focused && root.contains(focused))focused.focus({preventScroll:true});
  };
}

export function editTicket(head,parent,o,data,act,{group,node,field,button}) {
  if(!["review","missing","quote","kitchen"].includes(o.phase) || o.contactExpired || o.proposedAddress)return;
  const started=o.phase==="kitchen";
  if(started && o.paymentReview)return;
  const section=node(parent,"div",undefined,"zalo-edit");
  section.id="zalo-edit-"+o.id;
  section.hidden=true;
  const icon=button(head,"",()=>{
    section.hidden=!section.hidden;
    icon.setAttribute("aria-expanded",String(!section.hidden));
    if(section.hidden || section.querySelector("input"))return;
    render();
  },"zalo-pencil");
  icon.title=t("Sửa đơn","Edit order");
  icon.setAttribute("aria-label",icon.title+" "+o.id);
  icon.setAttribute("aria-controls",section.id);
  icon.setAttribute("aria-expanded","false");
  const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("width","20");svg.setAttribute("height","20");
  svg.setAttribute("fill","none");svg.setAttribute("stroke","currentColor");svg.setAttribute("stroke-width","1.8");
  svg.setAttribute("aria-hidden","true");
  const path=document.createElementNS(ns,"path");
  path.setAttribute("stroke-linecap","round");path.setAttribute("stroke-linejoin","round");
  path.setAttribute("d","M13 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-7 M16.5 4.5l3 3 M9 15l1-4 8.1-8.1a2.12 2.12 0 0 1 3 3L13 14Z");
  svg.append(path);icon.append(svg);
  function render(){
    const isSelected=p=>o.items.find(i=>i.name===p.name);
    const products=[...data.shop.products].sort((a,b)=>Number(!!isSelected(b))-Number(!!isSelected(a)));
    const first=node(section,"div");
    const more=products.some(p=>!isSelected(p)) && o.items.length?group(section,t("Thêm mặt hàng","Add items")):first;
    const fields=products.map(product=>{
      const previous=isSelected(product);
      const input=field(previous?first:more,product.name+" · "+money(product.price)+(product.unit?"/"+unitLabel(product.unit):""),previous?.count || 0,"number");
      if(["kg","lít","m"].includes(product.unit)){input.step="0.001";input.inputMode="decimal";}
      return {product,input};
    });
    const pickup=field(section,t("Khách tự lấy","Customer pickup"),"","checkbox");
    pickup.checked=o.pickup;
    const address=field(section,t("Địa chỉ giao","Delivery address"),o.address);
    const instruction=field(section,t("Lời dặn cho bếp hoặc kho","Preparation notes"),o.instruction || "");
    instruction.maxLength=120;
    const paid=field(section,t("Đã xác minh nhận trước (₫)","Verified deposit (₫)"),o.paymentReview?"":o.paid ?? 0,"number");
    if(o.paymentReview)node(section,"small",t("Kiểm tra tiền về. Nhập 0 nếu chưa nhận tiền.","Check the payment first. Enter 0 if nothing was received."));
    const ack=started?field(section,t("Tôi đã báo bếp hoặc kho dừng phiếu cũ và xác nhận họ đã dừng.","I confirmed the team stopped working on the old ticket."),"","checkbox"):null;
    if(started)paid.readOnly=true;
    const preview=node(section,"p");
    preview.setAttribute("role","status");
    const lines=()=>fields.map(({product,input})=>({product,count:input.value==="" && !input.validity.badInput?0:input.valueAsNumber})).filter(i=>i.count!==0);
    const send=button(section,t("Gửi báo giá để khách chốt","Send quote for approval"),()=>{
      if(!refresh())return;
      act("edit",{items:lines().map(({product,count})=>({name:product.name,count})),pickup:pickup.checked,
        address:pickup.checked?"":address.value.trim(),instruction:instruction.value,paid:paid.valueAsNumber,
        ...(ack?{stopped:ack.checked}:{}),consent:true});
    },"primary");
    function refresh(){
      address.disabled=pickup.checked;
      const fee=pickup.checked?0:data.shop.fee;
      const value=editPreview(lines(),fee,paid.valueAsNumber);
      preview.textContent=value?t("Phí giao ","Delivery ")+money(fee)+t(" · Tổng mới "," · New total ")+money(value.total)+
        (paid.valueAsNumber?t(" · Còn thu "," · Balance ")+money(value.remaining):""):t("Kiểm tra số lượng, đơn giá và tiền nhận trước.","Check quantity, price and deposit.");
      send.disabled=!!section.closest('[data-stale="true"]') || !value || (!pickup.checked && !address.value.trim()) || !!(ack && !ack.checked);
      return !send.disabled;
    }
    section.oninput=refresh;
    section.onchange=refresh;
    refresh();
  }
}
