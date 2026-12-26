import {interRaster, printFont} from "./zalo-print.js";
import {documentText,shopLabel,unitLabel} from "./zalo-language.js";
import {slipItems} from "./zalo-voucher.js";
const clean=v=>String(v).normalize("NFC").replace(/[\p{C}\s]+/gu," ").trim();
export async function exportPdf(pdf,data,renderGlyph) {
  const tr=documentText(data);
  const money=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
  const phases={missing:tr("Thiếu thông tin","Missing details"),review:tr("Cần duyệt","Needs review"),quote:tr("Chờ chốt","Awaiting confirmation"),kitchen:tr("Chuẩn bị","Preparing"),shipping:tr("Chờ giao hoặc lấy","Ready for handoff"),done:tr("Hoàn tất","Completed"),cancelled:tr("Đã hủy","Cancelled")};
  const doc=await pdf.PDFDocument.create();
  const raster=renderGlyph ?? await interRaster();
  const [normal,bold]=[400,600].map(weight=>printFont(pdf,doc,raster,weight));
  const design=data.design,logo=design?.logo?await doc.embedPng(design.logo):null;
  const ink=pdf.rgb(.10,.13,.18),soft=pdf.rgb(.30,.35,.42),rule=pdf.rgb(.82,.85,.87),accent=design?pdf.rgb(...design.color.slice(1).match(/../g).map(x=>parseInt(x,16)/255)):pdf.rgb(.02,.34,.31);
  const end=553,left=42,width=end-left;
  doc.setTitle("StartupBot · "+data.label);
  doc.setCreator("StartupBot");
  let page,y;
  function write(text,x,top,size=10,font=normal,color=ink,right=false,max=width) {
    const value=clean(text);
    const length=font.widthOfTextAtSize(value,size);
    if(length>max) size*=max/length;
    if(size<7) throw Error("report_too_wide");
    font.write(page,value,x-(right?font.widthOfTextAtSize(value,size):0),842-top,size,color);
  }
  function line(top) {
    page.drawLine({start:{x:left,y:842-top},end:{x:end,y:842-top},thickness:.6,color:rule});
  }
  function start() {
    if(doc.getPageCount()>=250) throw Error("narrow_period");
    page=doc.addPage([595,842]);
    if(logo)page.drawImage(logo,{x:({left:42,center:257,right:473})[design.align],y:792,width:80,height:32});
    else write(data.slip?"StartupBot · "+data.slip.sellerType:"StartupBot",left,43,13,bold,accent);
    if(!logo || design.align==="left")write((data.slip?data.slip.number:data.label)+"   /   VND",end,43,10,bold,soft,true,245);
    line(57);y=86;
  }
  function room(height) {
    if(y+height>772)start();
  }
  function paragraph(text,size=10,font=normal,color=soft) {
    let value=clean(text);
    while(value) {
      let part=value.slice(0,120);
      while(font.widthOfTextAtSize(part,size)>width-2) {
        const cut=part.lastIndexOf(" ");
        part=part.slice(0,cut>0?cut:Math.ceil(part.length/2));
      }
      room(16);write(part,left,y,size,font,color);y+=16;
      value=value.slice(part.length).trimStart();
    }
  }
  function drawItems(v){
    room(82);
    const tableHead=()=>{
      y+=14;page.drawRectangle({x:left,y:842-y-8,width,height:24,color:pdf.rgb(.92,.96,.96)});
      for(const [title,x,right] of [[tr("STT","No."),46],[tr("Tên hàng hóa, dịch vụ","Item or service"),77],[tr("ĐVT","Unit"),276],[tr("Số lượng","Quantity"),381,true],[tr("Đơn giá","Unit price"),455,true],[tr("Thành tiền","Amount"),549,true]])
        write(title,x,y,9,bold,accent,right);
      y+=25;
    };
    tableHead();
    for(const [no,name,unit,count,price,amount] of slipItems(data)) {
      if(y+36>770){start();paragraph(tr("Số ","No. ")+v.number+tr(" · Tiếp theo"," · Continued"));tableHead();}
      let part=clean(name),lines=[];
      while(part){
        let n=part.length;
        while(n>1 && normal.widthOfTextAtSize(part.slice(0,n),10)>191)n--;
        if(n<part.length && part.lastIndexOf(" ",n)>0)n=part.lastIndexOf(" ",n);
        lines.push(part.slice(0,n));part=part.slice(n).trimStart();
      }
      write(no,46,y,9);write(unit,276,y,9,normal,ink,false,53);
      for(const [val,x,w] of [[count,381,49],[price,455,70],[amount,549,91]])
        write(val.toLocaleString(tr("vi-VN","en-US")),x,y,10,normal,ink,true,w);
      for(const item of lines){write(item,77,y,10);y+=14;}
      line(y-5);y+=9;
    }
  }
  const t=data.totals;
  start();
  if(design?.rows) {
    paragraph(design.title,18,bold,ink);
    page.drawRectangle({x:left,y:842-y+2,width:45,height:2,color:accent});y+=13;
    for(let index=0;index<design.rows.length;index++){
      if(data.slip && index===design.itemAt){
        y+=10;drawItems(data.slip);index+=data.accounts[0].orders[0].items.length;continue;
      }
      const row=design.rows[index];
      const entries=row.map(v=>typeof v==="number"?v.toLocaleString(tr("vi-VN","en-US")):v);
      if(!entries.join("")){y+=14;continue;}
      if(entries.length===2 && normal.widthOfTextAtSize(clean(entries[0]),10)+bold.widthOfTextAtSize(clean(entries[1]),10)<width-18){
        room(21);write(entries[0],left,y);write(entries[1],end,y,10,bold,ink,true);y+=19;
      }else paragraph(entries.join("   ·   "),10,normal,ink);
    }
    if(!data.receipt)paragraph(tr("Bản tùy chỉnh để đối chiếu · ","Custom reconciliation report · ")+data.label+" · "+data.asOf);
  }
  if (data.receipt) {
    const o=data.accounts[0].orders[0],v=data.slip;
    if(!v)throw Error("missing_slip");
    const centered=(value,center,font=bold,size=10,max=width)=>{
      const w=font.widthOfTextAtSize(value,size);
      write(value,center-Math.min(w,max)/2,y,size,font,ink,false,max);
    };
    if(!design?.rows){
    y=81;
    paragraph(v.seller.name,12,bold,ink);
    paragraph(tr("Địa chỉ · ","Address · ")+(v.seller.address || "........................................................"));
    if(v.seller.tax)paragraph(tr("Mã số thuế · ","Tax ID · ")+v.seller.tax);
    y+=21;centered(v.title,297,bold,20);y+=21;
    centered(tr("Số ","No. ")+v.number+tr("   ·   Ngày lập "," · Issued ")+v.issued,297,normal);y+=28;
    paragraph(tr("Người mua · ","Buyer · ")+(v.buyer.name || "..............................................."),10,bold,ink);
    if(v.buyer.address)paragraph(tr("Địa chỉ bên mua · ","Buyer address · ")+v.buyer.address);
    if(v.buyer.tax)paragraph(tr("Mã số thuế bên mua · ","Buyer tax ID · ")+v.buyer.tax);
    paragraph(tr("Đơn ","Order ")+o.id+(v.sold?tr(" · Hoàn tất "," · Completed ")+v.sold:"")+" · "+(o.pickup?tr("Khách tự lấy","Pickup"):tr("Giao hàng","Delivery"))+tr(" · Đơn vị tiền VND"," · Currency VND"));
    drawItems(v);
    room(data.payment?330:201);y+=9;
    for(const [label,k] of [[tr("Cộng tiền hàng","Subtotal"),"goods"],[tr("Phí giao hàng","Delivery fee"),"fees"],[tr("Tổng cộng","Total"),"gross"],[tr("Đã nhận","Received"),"verified"],[tr("Còn phải thu","Balance due"),"unsettled"]]) {
      const weight=["gross","unsettled"].includes(k)?bold:normal;
      write(label,left,y,10,weight);write(money(t[k]),end,y,11,weight,k==="unsettled"?accent:ink,true);y+=18;
    }
    paragraph(tr("Tổng tiền bằng chữ · ","Amount in words · ")+v.words,10,bold,ink);
    }
    if(data.payment && t.unsettled>0) {
      room(146);
      const qr=await doc.embedPng(data.payment.image);
      page.drawImage(qr,{x:left,y:842-y-119,width:117,height:117});
      write(tr("Quét VietQR · ","Scan VietQR · ")+money(t.unsettled),174,y+25,12,bold,accent);
      const note=clean(o.id+" "+data.payment.note);
      write(tr("Nội dung chuyển khoản","Transfer reference"),174,y+46,9,normal,soft);
      for(let n=0;n<note.length;n+=40)write(note.slice(n,n+40),174,y+61+Math.floor(n/40)*13,10,bold,ink,false,377);
      write(tr("Kiểm tra người nhận. Nếu đã trả, vui lòng không thanh toán lại.","Check the recipient. Do not pay again if you have already paid."),174,y+108,9,normal,soft,false,377);
      y+=136;
    }
    if(design?.note)paragraph(design.note,10,bold,ink);
    room(86);paragraph(v.warning,9);y+=10;
    if(!design?.rows){
    const cell=width/v.signers.length;
    for(const [i,signer] of v.signers.entries())centered(signer,left+cell*(i+.5),bold,10,cell-5);
    y+=15;
    for(let i=0;i<v.signers.length;i++)centered(tr("(Ký, ghi rõ họ tên)","(Signature and full name)"),left+cell*(i+.5),normal,8,cell-4);
  }
  } else if(!design?.rows) {
  write(design?.title || tr("Doanh thu và công nợ","Sales and receivables"),left,98,24,bold,ink,false,width);y=122;
  paragraph((data.book || data.receipt?data.accounts[0].name:tr("Tất cả cửa hàng","All shops"))+" · "+t.finished+tr(" đơn hoàn tất · "," completed orders · ")+data.asOf);
  page.drawRectangle({x:left,y:842-y-84,width,height:76,color:pdf.rgb(.94,.97,.97)});
  for(const [name,value,x] of [[data.receipt?tr("Tổng đơn","Order total"):tr("Doanh thu tiền hàng","Product sales"),data.receipt?t.gross:t.goods,56],[data.receipt?tr("Còn phải thu","Balance due"):tr("Còn phải thu cuối kỳ","Closing receivables"),t.unsettled,317]]) {
    write(name,x,y+32,10,bold,soft);
    write(money(value),x,y+62,18,bold,accent,false,221);
  }
  y+=117;
    write(tr("Tiền trong kỳ","Cash flow"),left,y,13,bold);write(tr("Đối chiếu công nợ","Receivables"),315,y,13,bold);y+=26;
    const pairs=[
      [tr("Phí giao","Delivery fees"),"fees",tr("Nợ đầu kỳ","Opening balance"),"opening"],[tr("Tổng đơn xong","Completed order value"),"gross",tr("Nợ phát sinh","New receivables"),"issued"],
      [tr("Đã nhận","Received"),"received",tr("Thu nợ","Debt collected"),"recovered"],[tr("Đã hoàn","Refunded"),"returned",tr("Trả trước","Deposits"),"advances"],
      [tr("Điều chỉnh","Adjustments"),"adjustment",tr("Đang thu hộ","To collect on delivery"),"cod"],[tr("Thu ròng","Net receipts"),"net",tr("Cần hoàn","Refunds due"),"refund"]];
    for(const [a,b,c,d] of pairs){
      write(a,left,y,10,normal,soft);write(money(t[b]),279,y,10,bold,ink,true,136);
      write(c,315,y,10,normal,soft);write(money(t[d]),end,y,10,bold,ink,true,136);
      line(y+8);y+=25;
    }
    y+=12;
    paragraph(tr("Chỉ dùng đối chiếu nội bộ. Thu ròng gồm cọc, thu nợ, điều chỉnh và tiền hoàn.","For reconciliation only. Net receipts include deposits, debt payments, adjustments and refunds."));
    paragraph(tr("Chi tiết có thể gồm nợ chuyển kỳ. Doanh thu chỉ tính khi hoàn tất đơn.","Details may include older balances. Sales are recorded on completion."));
    if(data.accounts.some(a=>a.legacy))paragraph(tr("Ngày ghi nhận từ sổ cũ là ước tính.","Dates on migrated records are estimates."),10,bold);
    for(const a of data.accounts) {
      const title=a.name+" · "+shopLabel(a.slot,tr)+" · "+a.book.slice(0,8);
      room(98);y+=16;paragraph(title,13,bold,accent);
      paragraph(a.summary.finished+tr(" đơn xong · Tiền hàng "," completed orders · Goods ")+money(a.summary.goods)+tr(" · Còn thu "," · Balance due ")+money(a.summary.unsettled));
      for(const o of a.orders) {
        if(y+70>772){start();paragraph(title,12,bold,accent);}
        const paid=(o.paid||0)+(o.settled||0);
        y+=9;line(y-8);y+=10;
        write(o.id+" · "+(o.refunded?tr("Đã hoàn tiền","Refunded"):phases[o.phase])+" · "+o.time,left,y,10,bold,ink,false,344);
        if(o.total)write(money(o.total),end,y,11,bold,ink,true,158);
        y+=16;
        paragraph(o.items.map(i=>i.name+" · "+(i.count?.toLocaleString(tr("vi-VN","en-US")) || "?")+" "+(unitLabel(i.unit,i.count,tr) || "")+" × "+money(i.price ?? 0)).join("   /   "),9);
        paragraph(tr("Phí giao ","Delivery ")+money(o.fee||0)+tr(" · Đã nhận "," · Received ")+money(paid)+tr(" · Còn thu "," · Balance due ")+money(o.due||0)+
          (o.phase==="cancelled" && paid?" · "+(o.refunded?tr("Đã hoàn ","Refunded "):tr("Cần hoàn ","Refund due "))+money(paid):""),9);
      }
    }
  }
  if(!data.receipt && design?.note)paragraph(design.note,10,bold,ink);
  const pages=doc.getPages();
  for(const [i,p] of pages.entries()) {
    page=p;line(789);write(data.receipt?"StartupBot · "+data.slip.number+tr(" · Bản in "," · Printed ")+data.asOf:tr("StartupBot · Sổ kinh doanh","StartupBot · Business ledger"),left,807,9,normal,soft);
    write((i+1)+" / "+pages.length,end,807,9,bold,soft,true);
  }
  normal.finish();bold.finish();
  return doc.save();
}
