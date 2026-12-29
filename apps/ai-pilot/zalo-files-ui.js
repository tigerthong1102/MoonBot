import {actionIcon} from "./zalo-share-ui.js";
import {periodLabel,unitLabel,shopText as tr} from "./zalo-language.js";
import {layoutEditor} from "./zalo-layout-ui.js";
import {vietnameseSlip} from "./zalo-voucher.js";
import {slipOptions} from "./zalo-voucher-ui.js";
import {eligibleQr,slipPaymentNote,transferImage} from "./zalo-payment-ui.js";

function add(parent,tag,text) {
  const e=document.createElement(tag);
  e.textContent=text;
  parent.append(e);
  return e;
}
function button(parent,title,action) {
  const b=add(parent,"button",title);
  b.type="button";
  b.className="ui-button";
  b.onclick=action;
  return b;
}
function convert(job) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL("./zalo-file-worker.js",import.meta.url));
    const dispose=()=>{clearTimeout(timer);worker.terminate();};
    const fail=()=>{dispose();reject(Error("conversion"));};
    const timer=setTimeout(fail,job.kind==="pdf"?90000:20000);
    worker.onerror=fail;
    worker.onmessage=({data})=>{
      if(data.error==="narrow_period") {dispose();reject(Error("narrow_period"));return;}
      if (data.error) return fail();
      dispose();resolve(data);
    };
    worker.postMessage({...job,language:tr("vi","en")});
  });
}

export function orderReceipt(s,o,details) {
  if(!o || o.phase!=="done" || o.hold) throw Error("unconfirmed");
  const total=o.total,paid=o.paid||0,settled=o.settled||0,verified=paid+settled;
  const asOf=new Date().toLocaleString(tr("vi-VN","en-US"),{timeZone:"Asia/Ho_Chi_Minh"});
  const summary={finished:1,goods:total-o.fee,fees:o.fee,gross:total,verified,unsettled:total-verified};
  const order={id:o.id,phase:"done",time:asOf,items:o.items.map(({name,count,unit,price})=>({name,count,unit,price})),
    total,fee:o.fee,pickup:o.pickup,paid,settled,due:summary.unsettled};
  const language=tr("vi","en");
  const slip=vietnameseSlip(s,o,details,language);
  return {language,receipt:true,period:"order",label:slip.title+" "+o.id,slip,asOf,totals:summary,
    accounts:[{slot:s.slot,name:slip.seller.name,summary,orders:[order],closed:[]}]};
}

const localReport=data=>({...data,language:tr("vi","en"),label:periodLabel(data)});
export function fileTools({api,owner,request,announce,active}) {
  function section(parent,s,fill,order) {
    const panel=add(parent,"details","");
    add(panel,"summary",order?tr("Lưu phiếu ","Save slip ")+order.id:fill?tr("Dùng bảng giá Excel","Use an Excel price list"):s?.period?tr("Xuất báo cáo kỳ này","Export period report"):tr("Bảng giá và xuất sổ","Prices and exports"));
    const status=add(panel,"p","");
    status.setAttribute("role","status");
    const controls=add(panel,"div","");
    const preview=add(panel,"div","");
    const read=order?slipOptions(controls,s,order):undefined;
    let busy=false;
    async function run(work,failure) {
      if (busy) return;
      const user=owner(),epoch=active();
      const current=()=>panel.isConnected && panel.open && user===owner() && epoch!==null && active()===epoch;
      if (!current()) return;
      busy=true;controls.inert=true;status.textContent=tr("Đang xử lý…","Processing…");
      try {
        await work(current);
        if (current()) status.textContent="";
      } catch (e) {
        if (current()) status.textContent=e.message==="layout_changed"?tr("Mẫu vừa đổi ở thiết bị khác. Mở lại sổ để kiểm tra.","The template changed on another device. Reopen the ledger to review."):e.message==="layout_busy"?tr("Đợi mẫu và logo tải xong rồi thử lại.","Wait for the template and logo to load."):["unknown_field","invalid_layout"].includes(e.message)?tr("Kiểm tra các trường trong mẫu.","Check the template fields."):e.message==="invalid_party"?tr("Kiểm tra tên và mã số thuế của người mua.","Check the buyer name and tax ID."):e.message==="order_changed"?tr("Đơn hoặc QR vừa thay đổi. Đóng phiếu và tải lại.","The order or QR changed. Close the slip and refresh."):e.message==="narrow_period"?tr("Báo cáo quá dài. Chọn kỳ ngắn hơn hoặc tải Excel.","Report too long. Select a shorter period or download Excel."):failure;
      } finally {
        busy=false;controls.inert=false;
        if (!current()) status.textContent="";
      }
    }
    const ready=add(panel,"div","");
    ready.className="controls";
    if(order){
      const reset=()=>ready.replaceChildren();
      controls.addEventListener("input",reset);
      controls.addEventListener("toggle",reset,true);
    }
    const style=fill?null:layoutEditor({parent:controls,api,s,order,kind:()=>controls.querySelector("select").value,
      sample:()=>order?orderReceipt(s,order,read()):s?.totals?localReport(s):{language:tr("vi","en"),accounts:[],label:tr("Kỳ mẫu","Sample period"),asOf:"",totals:{goods:0,fees:0,gross:0,received:0,unsettled:0,returned:0,net:0,opening:0,finished:0}},
      reset:()=>ready.replaceChildren()});
    function download(kind,shop) {
      ready.replaceChildren();
      void run(async current=>{
        const prices=kind==="prices",ext=prices?"xlsx":kind;
        if(order) {
          const fresh=await (await api("zalo-shop",{action:"sync",slot:s.slot})).json();
          const updated=fresh.orders?.find(o=>o.id===order.id && o.at===order.at);
          if(!current())return;
          if(fresh.thread!==s.thread || !updated || updated.revision!==order.revision || updated.paymentCode!==order.paymentCode ||
              fresh.phase!==s.phase || JSON.stringify(fresh.seller)!==JSON.stringify(s.seller) || fresh.payment?.bits!==s.payment?.bits || fresh.payment?.note!==s.payment?.note)
            throw Error("order_changed");
        }
        let ledger=prices?undefined:order?orderReceipt(s,order,read()):await (await api("zalo-shop",{action:"report",period:s?.period,book:s?.book})).json();
        if (!current()) return;
        if(!prices)ledger=await style(order?ledger:localReport(ledger));
        if(!current())return;
        if(order && kind==="pdf" && eligibleQr(s,order))
          ledger.payment={image:transferImage(s.payment.bits).toDataURL("image/png"),note:slipPaymentNote(s,order)};
        const {bytes}=await convert({kind,shop,ledger});
        if (!current()) return;
        const types={pdf:"application/pdf",xml:"application/xml",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",txt:"text/plain;charset=utf-8"};
        const suffix=s?.period?"-"+s.period+(s.book?"-"+s.book.slice(0,8):""):"";
        const priceName=shop?tr("Bang-gia","Prices"):tr("Bang-gia-mau","Sample-prices");
        const name=(order?ledger.slip.number:prices?priceName:tr("So-van-hanh","Ledger")+suffix)+"."+ext;
        const file=new File([bytes],name,{type:types[ext]});
        const save=()=>{
          if(!current()) return;
          const link=add(panel,"a",tr("Tải tệp","Download file"));
          const url=URL.createObjectURL(file);
          link.href=url;link.download=name;link.click();link.remove();
          setTimeout(()=>URL.revokeObjectURL(url),30000);
        };
        save();
        button(ready,tr("Tải lại ","Reload ")+ext.toUpperCase(),save);
        if(navigator.share && navigator.canShare?.({files:[file]})) {
          actionIcon(button(ready,tr("Chia sẻ tệp ","Share file ")+ext.toUpperCase(),async()=>{
            if(!current()) return;
            try {await navigator.share({files:[file],title:name});}
            catch(e) {if(current() && e.name!=="AbortError")status.textContent=tr("Hãy mở tệp đã tải và chọn Chia sẻ.","Open the downloaded file and select Share.");}
          }),"share");
        } else add(ready,"small",tr("Mở tệp đã tải để chuyển tiếp hoặc chia sẻ.","Open the downloaded file to forward or share it."));
      },tr("Không tạo được tệp. Kiểm tra kết nối rồi thử lại.","Could not create the file. Check your connection and try again."));
    }
    if (!fill) {
      add(controls,"p",order?tr("Phiếu đối chiếu, không thay thế hóa đơn điện tử. Không tự điền địa chỉ khách từ tin nhắn.","For reconciliation only. This slip does not replace an electronic invoice. Buyer details are optional."):s?.period?tr("Xuất sổ theo kỳ và cửa hàng đang chọn. Không kèm địa chỉ hoặc nội dung tin nhắn.","Export the selected period and shop. Addresses and chat content are excluded."):tr("Xuất sổ toàn bộ thời gian của các cửa hàng. Không kèm địa chỉ hoặc nội dung tin nhắn.","Export all shops for all time. Addresses and chat content are excluded."));
      const actions=add(controls,"div","");
      actions.className="controls";
      for (const [kind,name] of [["xlsx","Excel"],["pdf","PDF"],["xml","XML"],["docx","Word"],["txt",tr("Ghi chú (.txt)","Note (.txt)")]]) {
        button(actions,name,()=>download(kind));
        actions.lastElementChild.dataset.report=kind;
      }
    }
    if (order || (!fill && s?.phase!=="active")) return;
    add(controls,"p",tr("Tệp .xlsx tối đa 512 KB, một trang, tối đa 50 dòng hàng. Dùng giá cố định bằng đồng, không dùng công thức.","Upload a single-sheet .xlsx file up to 512 KB and 50 items. Use plain values in the template columns."));
    const prices=add(controls,"div","");
    prices.className="controls";
    button(prices,tr("Tải bảng giá mẫu","Download sample price list"),()=>download("prices"));
    if (s?.shop) button(prices,tr("Tải bảng giá hiện tại","Download current prices"),()=>download("prices",s.shop));
    const input=add(add(controls,"label",tr("Chọn bảng giá Excel","Choose an Excel price list")),"input","");
    input.type="file";input.accept=".xlsx";
    input.onchange=()=>{
      const file=input.files?.[0];
      input.value="";preview.replaceChildren();
      if (!file) return;
      void run(async current=>{
        if (!/\.xlsx$/i.test(file.name) || file.size>524288) throw Error();
        const bytes=await file.arrayBuffer();
        if (!current()) return;
        const {products}=await convert({kind:"read",bytes,existing:s?.shop?.products});
        if (!current()) return;
        add(preview,"strong",products.length+tr(" mặt hàng · Kiểm tra trước khi thay bảng giá"," items · Review before replacing prices"));
        for (const p of products) add(preview,"p",p.name+" · "+p.price.toLocaleString(tr("vi-VN","en-US"))+" ₫"+(p.unit?"/"+unitLabel(p.unit):"")+(p.stockBasis==="physical"?tr(" · Tồn kho "," · Stock "):tr(" · Tồn đầu ca "," · Opening stock "))+p.limit);
        const accept=add(preview,"div","");
        button(accept,fill?tr("Điền vào bảng hàng","Fill price list"):tr("Lưu bảng giá mới","Save new prices"),()=>{
          if (!current() || busy) return;
          if (!fill) return request("importCatalog",{products,consent:true});
          fill(products);panel.open=false;preview.replaceChildren();
          announce(tr("Đã điền bảng hàng. Kiểm tra phí giao và xác nhận để lưu.","Items filled in. Check delivery fees and confirm to save."));
        });
      },tr("Chưa đọc được bảng giá. Dùng đúng cột trong tệp mẫu, bỏ dòng ẩn, tên trùng, liên kết và công thức.","Use the sample columns. Remove formulas, hidden rows and merged cells."));
    };
  }
  return section;
}
