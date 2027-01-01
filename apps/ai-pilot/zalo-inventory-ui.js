import {shareText} from "./zalo-share-ui.js";
import {shopText as tr,unitLabel} from "./zalo-language.js";

const locale=()=>tr("vi-VN","en-US");
const number=n=>n.toLocaleString(locale(),{maximumFractionDigits:3});
const qty=(n,unit)=>number(n)+(unit?" "+unitLabel(unit,n):"");
const cash=n=>number(n)+" ₫";
const labels=()=>({
  opening:tr("Tồn đầu","Opening stock"),closing:tr("Ngừng theo dõi","Tracking stopped"),
  in:tr("Nhập kho","Receive stock"),out:tr("Xuất ngoài đơn","Other stock out"),
  count:tr("Kiểm kê","Stock count"),settings:tr("Giá nhập và cảnh báo","Unit cost and low stock"),
  sale:tr("Đã giao","Delivered")
});

export function stockFigures(s){
  if(s.inventory?.enabled)return [true,s.inventory.rows];
  return [false,s.shop?.products,s.orders.filter(o=>["kitchen","shipping","done"].includes(o.phase)).map(o=>o.items)];
}

export function sameDeskAccess(before,after){
  return !!before && ["thread","slot","authority","canManage","phase"].every(key=>before[key]===after[key]);
}

export function retainStockDrafts(root,before,after){
  const panel=root.querySelector(".zalo-stock[open]");
  if(!panel || !sameDeskAccess(before,after) || !before.inventory?.enabled || !after.inventory?.enabled)return;
  const focus=root.getRootNode().activeElement;
  const filter=panel.querySelector("input[type=search]");
  const rows=s=>new Map((s.inventory.rows??[]).map(row=>[row.name,JSON.stringify(row)]));
  const old=rows(before),fresh=rows(after),drafts=new Map();
  for(const item of panel.querySelectorAll("[data-stock-item][open]")){
    const select=item.querySelector("select"),name=item.dataset.stockItem;
    if(!select || !old.has(name))continue;
    const fields=[...item.querySelectorAll("input")];
    if(item.hasAttribute("data-sync") && !item.contains(focus))continue;
    drafts.set(name,{op:select.value,same:old.get(name)===fresh.get(name),
      values:fields.map(input=>input.value),focus:[select,...fields].indexOf(focus)});
  }
  return ()=>{
    const stock=root.querySelector(".zalo-stock[open]");
    if(!stock)return;
    if(filter && focus===filter){
      const search=stock.querySelector("input[type=search]");
      search?.focus({preventScroll:true});
      search?.setSelectionRange(filter.selectionStart,filter.selectionEnd);
    }
    for(const item of stock.querySelectorAll("[data-stock-item]")){
      const draft=drafts.get(item.dataset.stockItem),select=item.querySelector("select");
      if(!select || !draft)continue;
      select.value=draft.op;select.onchange();
      if(!draft.same){item.open=false;continue;}
      const fields=[...item.querySelectorAll("input")];
      if(fields.length!==draft.values.length)continue;
      fields.forEach((input,i)=>{input.value=draft.values[i];input.oninput?.();});
      const target=[select,...fields][draft.focus];
      if(!item.hidden && target)target.focus({preventScroll:true});
      delete item.dataset.sync;
    }
  };
}

export function inventoryPanel(parent,s,request,{node,group,button,field}){
  const state=s.inventory,enabled=!!state?.enabled;
  const rows=state?.rows??[];
  const low=rows.filter(r=>r.low).length;
  const title=tr("Kho","Inventory")+(low?" · "+low+tr(" cần nhập"," to restock"):"");
  const panel=group(parent,title);
  panel.className="zalo-stock";
  panel.dataset.sync="";
  const send=(operation,data={})=>request("inventory",{operation,authority:s.authority,consent:true,...data});
  const list=[];
  function renderShare(parent,lines) {
    if(parent.dataset.stale)return;
    parent.dataset.summary="stock";
    parent.replaceChildren();
    if(lines.length)shareText(parent,[tr("Kho","Stock"),...lines].join("\n"),undefined,false,true);
  }
  if(!enabled){
    node(panel,"p",tr("Dùng số lượng trong bảng giá làm tồn đầu. Đơn đã chốt được giữ hàng, giao xong mới xuất kho. Hàng còn lại chuyển sang ca sau.",
      "Start with quantities from your price list. Confirmed orders reserve stock. Delivery deducts it. Remaining stock carries to the next shift."));
    if(s.canManage!==false)button(panel,tr("Bật theo dõi kho","Track inventory"),()=>send("enable"),"primary");
    for(const p of s.shop.products){
      const sum=phases=>s.orders.filter(o=>phases.includes(o.phase)).reduce((n,o)=>n+(o.items.find(i=>i.name===p.name)?.count||0),0);
      list.push(p.name+" · "+cash(p.price)+tr(" · Còn bán "," · Available ")+qty(p.limit-sum(["kitchen","shipping","done"]),p.unit));
      node(panel,"p",p.name+tr(" · Cần làm "," · To prepare ")+qty(sum(["kitchen"]),p.unit)+tr(" · Còn bán "," · Available ")+qty(p.limit-sum(["kitchen","shipping","done"]),p.unit));
    }
  }else{
    const priced=rows.filter(r=>r.value!==undefined);
    if(priced.length){
      const totals=node(panel,"dl","","zalo-cash");
      node(totals,"dt",tr("Giá trị tồn ước tính","Estimated value"));
      node(totals,"dd",cash(priced.reduce((n,r)=>n+BigInt(r.value),0n)));
      node(panel,"small",tr("Theo giá nhập gần nhất của ","At the latest unit cost for ")+priced.length+"/"+rows.length+tr(" mặt hàng."," items."),"quiet");
    }
    if(!rows.length)node(panel,"p",tr("Thêm hàng vào bảng giá để bắt đầu.","Add an item to your price list to get started."));
    const tools=node(panel,"div","","zalo-stock-tools");
    tools.hidden=!rows.length;
    const filter=field(tools,tr("Tìm mặt hàng","Find an item"),"","search");
    const restock=button(tools,tr("Cần nhập","Restock")+" · "+low,()=>{
      restock.setAttribute("aria-pressed",String(restock.getAttribute("aria-pressed")!=="true"));
      filter.oninput();
    });
    restock.hidden=!low;
    restock.setAttribute("aria-pressed","false");
    const normalize=v=>v.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim();
    const items=[];
    for(const r of [...rows].sort((a,b)=>Number(b.low)-Number(a.low))){
      const item=group(panel,"");
      list.push(r.name+tr(" · Còn bán "," · Available ")+qty(r.available,r.unit)+tr(" · Đã giữ "," · Reserved ")+qty(r.held,r.unit));
      item.dataset.stockItem=r.name;
      item.dataset.sync="";
      item.addEventListener("input",()=>{delete item.dataset.sync;},true);
      item.addEventListener("change",()=>{delete item.dataset.sync;},true);
      const summary=item.querySelector("summary");
      const line=node(summary,"span","","zalo-stock-line");
      node(line,"span",r.name);
      node(line,"strong",qty(r.available,r.unit));
      const status=r.low?(r.available?tr("Sắp hết","Low"):tr("Hết hàng","Out of stock")):tr("Còn bán","Available");
      node(summary,"span",status,"zalo-stock-status");
      items.push([item,normalize(r.name),r.low]);
      if(r.low)item.className="zalo-stock-low";
      const stats=node(item,"dl","","zalo-cash");
      for(const [label,value] of [[tr("Tồn thực tế","On hand"),r.onHand],[tr("Đã giữ","Reserved"),r.held],
        [tr("Cần làm","To prepare"),r.preparing],[tr("Đã giao trong ca","Delivered this shift"),r.sold],
        [tr("Cảnh báo khi còn","Low stock at"),r.minimum]]){
        node(stats,"dt",label);node(stats,"dd",qty(value,r.unit));
      }
      if(r.cost!==undefined){node(stats,"dt",tr("Giá nhập","Unit cost"));node(stats,"dd",cash(r.cost));}
      node(item,"small",tr("Chốt đơn giữ hàng. Giao xong mới trừ tồn thực tế.",
        "Confirmation reserves stock. Delivery deducts it from the on-hand count."),"quiet");
      if(s.canManage===false)continue;
      const choice=node(node(item,"label",tr("Thao tác","Action")),"select");
      for(const k of ["in","out","count","settings"])node(choice,"option",labels()[k]).value=k;
      const fields=node(item,"div");
      function draw(){
        fields.replaceChildren();
        const op=choice.value,settings=op==="settings";
        const name=settings?tr("Mức cảnh báo","Low stock at"):op==="count"?tr("Số đếm thực tế, gồm cả hàng đã giữ","Count including reserved stock"):tr("Số lượng","Quantity");
        const amount=field(fields,name+(r.unit?" ("+unitLabel(r.unit)+")":""),settings?String(r.minimum):"","number");
        if(["kg","lít","m"].includes(r.unit)){amount.step="any";amount.inputMode="decimal";}
        amount.required=true;amount.max=op==="in"?String(Math.round((100000-r.onHand)*1000)/1000):"100000";
        if(op==="in" || op==="out")amount.min=amount.step==="any"?"0.001":"1";
        const cost=(settings||op==="in")?field(fields,tr("Giá nhập mỗi đơn vị (₫), nếu có","Optional unit cost (₫)"),settings?String(r.cost??""):"","number"):undefined;
        if(cost)cost.max="1000000000";
        const hint=node(fields,"small","");
        hint.setAttribute("role","status");
        function preview(){
          const n=amount.valueAsNumber;
          const left=op==="count"?n-r.held:r.available+n*(op==="in"?1:-1);
          hint.textContent=settings||!Number.isFinite(n)?"":Math.round(left*1000)<0?
            tr("Không đủ hàng sau khi trừ phần đã giữ.","That would use reserved stock."):
            tr("Còn bán sau khi lưu ","Available after saving ")+qty(Math.round(left*1000)/1000,r.unit);
        }
        amount.oninput=preview;
        button(fields,settings?tr("Lưu thiết lập","Save settings"):tr("Ghi sổ kho","Save movement"),()=>{
          if(!amount.reportValidity() || (cost && !cost.reportValidity()))return;
          const n=amount.valueAsNumber;
          if(Math.round(n*1000)/1000!==n){hint.textContent=tr("Dùng tối đa 3 chữ số thập phân.","Use up to three decimal places.");return;}
          if((op==="out" && n>r.available)||(op==="count" && n<r.held)){preview();return;}
          return send(op,{name:r.name,...(settings?{minimum:n}:{amount:n}),...(cost?.value?{cost:cost.valueAsNumber}:{})});
        },"primary");
      }
      choice.onchange=draw;draw();
    }
    const empty=node(panel,"p",tr("Không tìm thấy mặt hàng.","No matching items."));
    empty.hidden=true;
    empty.setAttribute("role","status");
    const actions=node(panel,"div");
    renderShare(actions,list);
    filter.oninput=()=>{
      const query=normalize(filter.value);
      for(const [item,name,low] of items)item.hidden=!name.includes(query)||(!low && restock.getAttribute("aria-pressed")==="true");
      empty.hidden=items.some(([item])=>!item.hidden);
      renderShare(actions,list.filter((_,i)=>!items[i][0].hidden));
    };
  }
  if(!enabled && list.length)renderShare(node(panel,"div"),list);
  historyPanel(panel,state,inventoryBefore=>request("sync",{changePage:true,inventoryBefore}),{node,group,button});
  if(enabled && s.canManage!==false){
    const settings=group(panel,tr("Quản lý theo dõi kho","Manage tracking"));
    node(settings,"p",tr("Khi tắt, bạn tự nhập số lượng cho ca mới. Sổ đã ghi vẫn được giữ.",
      "If you turn tracking off, enter quantities for each new shift. Your history is retained."));
    button(settings,tr("Tắt theo dõi kho","Stop tracking"),()=>send("disable"));
  }
}

export function historyPanel(panel,state,page,{node,group,button}){
  if(state?.entries.length){
    const history=group(panel,tr("Sổ nhập xuất · Tất cả các ca","Stock history · All shifts"));
    history.className="zalo-stock-log";
    history.open=!!state.before;
    if(state.before)button(history,tr("Mới nhất","Latest"),()=>page());
    for(const entry of state.entries){
      const date=new Date(entry.at).toLocaleString(locale(),{timeZone:"Asia/Ho_Chi_Minh",dateStyle:"short",timeStyle:"short"});
      node(history,"strong",labels()[entry.type]+(entry.order?" · "+entry.order:""));
      node(history,"small",date);
      for(const line of entry.lines){
        const facts=[line.name];
        if(entry.type!=="settings")facts.push((entry.type==="in"?"+":"")+qty(line.count,line.unit));
        if(line.onHand!==undefined)facts.push(tr("Tồn ","Balance ")+qty(line.onHand,line.unit));
        if(Number.isFinite(line.minimum))facts.push(tr("Ngưỡng ","Alert at ")+qty(line.minimum,line.unit));
        if(Number.isSafeInteger(line.cost))facts.push(cash(line.cost));
        node(history,"p",facts.join(" · "));
      }
    }
    if(state.next)button(history,tr("Xem trước đó","Older movements"),()=>page(state.next));
  }
}
