import {catalogUnit,documentText,shopLabel,unitLabel} from "./zalo-language.js";
import {brandOffice} from "./zalo-office-logo.js";
import {columns,englishColumns,slipRows} from "./zalo-voucher.js";
const key=s=>String(s).normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim().replace(/\s+/g," ");
const invalid=()=>{throw Error("invalid_catalog");};
const safe=v=>typeof v==="string" && /^[\s]*[=+@-]/.test(v)?"'"+v:v;

// Bound ordinary OOXML containers before the isolated reader expands any worksheets.
function checkWorkbook(bytes) {
  if (!bytes || bytes.byteLength<22 || bytes.byteLength>524288) invalid();
  const view=ArrayBuffer.isView(bytes)?new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength):new DataView(bytes);
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
  const end=view.byteLength-22;
  if (u32(0)!==0x04034b50 || u32(end)!==0x06054b50 || u16(end+20) || u32(end+4)) invalid();
  const count=u16(end+10),start=u32(end+16);
  if (!count || count>128 || count!==u16(end+8) || start+u32(end+12)!==end) invalid();
  let cursor=start,expanded=0;
  for(let i=0;i<count;i++) {
    if (cursor+46>end || u32(cursor)!==0x02014b50 || u16(cursor+8)&1 || ![0,8].includes(u16(cursor+10))) invalid();
    const local=u32(cursor+42),size=u32(cursor+24);
    expanded+=size;
    if (expanded>4194304 || local+30>start || u32(local)!==0x04034b50 ||
        u32(local+22)>size || local+30+u16(local+26)+u16(local+28)+u32(cursor+20)>start) invalid();
    cursor+=46+u16(cursor+28)+u16(cursor+30)+u16(cursor+32);
  }
  if (cursor!==end) invalid();
}
export function readPriceList(X,bytes,existing=[]) {
  checkWorkbook(bytes);
  const book=X.read(bytes,{type:"array",cellFormula:true,cellStyles:true,bookVBA:true,sheetRows:52});
  if (book.SheetNames.length!==1 || book.vbaraw || book.Workbook?.Sheets?.[0]?.Hidden) invalid();
  const sheet=book.Sheets[book.SheetNames[0]];
  const area=X.utils.decode_range(sheet["!fullref"] || sheet["!ref"] || "");
  if (area.s.r || area.s.c || area.e.r<1 || area.e.r>50 || area.e.c>3 || sheet["!merges"]?.length) invalid();
  const cell=(r,c)=>{
    if (sheet["!rows"]?.[r]?.hidden || sheet["!cols"]?.[c]?.hidden) invalid();
    const value=sheet[X.utils.encode_cell({r,c})];
    if (!value) return "";
    if (value.f || value.F || value.l || !["s","n"].includes(value.t)) invalid();
    return value.v;
  };
  const keys=["ten hang|ten hang hoa|ten mon|ten san pham|san pham|mat hang|mon|dich vu|item|product|service","don gia|gia|gia ban|gia vnd|don gia vnd|unit price|price|price vnd","ton dau ca|ton kho|ton|so luong|con lai|stock|opening stock|quantity","don vi|don vi tinh|dvt|unit"];
  const columns=[];
  for(let c=0;c<=area.e.c;c++){
    const idx=keys.findIndex(names=>names.split("|").includes(key(cell(0,c))));
    if (idx<0 || columns[idx]!==undefined) invalid();
    columns[idx]=c;
  }
  if (columns[0]===undefined || columns[1]===undefined || columns[2]===undefined) invalid();
  const physical=["ton kho","stock","con lai"].includes(key(cell(0,columns[2])));
  const products=[],names=new Set();
  for(let r=1;r<=area.e.r;r++){
    const name=String(cell(r,columns[0])).trim();
    const value=cell(r,columns[1]);
    if (typeof value==="number" && !Number.isSafeInteger(value)) invalid();
    const raw=String(value).trim().replace(/\s*(?:₫|đ|vnd)$/iu,"");
    const englishPrice=["unit price","price","price vnd"].includes(key(cell(0,columns[1])));
    const valid=englishPrice?/^(?:\d{1,3}(?:,\d{3})+|\d+)$/:/^(?:\d{1,3}(?:\.\d{3})+|\d+)$/;
    const price=valid.test(raw)?Number(raw.replaceAll(englishPrice?",":".","")):NaN;
    const quantity=cell(r,columns[2]);
    const stock=String(quantity).trim();
    const unit=columns[3]===undefined?"":catalogUnit(String(cell(r,columns[3])).trim().toLowerCase());
    const retained=typeof quantity==="number" && quantity>100000 &&
      existing.some(p=>p.name===name && (p.unit??"")===unit && p.limit===quantity);
    const validOpening=Number(stock)<=100000 && (/^\d{1,6}$/.test(stock) ||
      (typeof quantity==="number" && ["kg","lít","m"].includes(unit) && /^\d{1,6}\.\d{1,3}$/.test(stock)));
    if (!/^[\p{L}0-9][\p{L}0-9 .'-]{0,47}$/u.test(name) || names.has(key(name)) || !Number.isSafeInteger(price) ||
        price<1 || price>1e9 || (!retained && !validOpening) || unit.length>16) invalid();
    names.add(key(name));products.push({name,price,limit:Number(stock),...(unit?{unit}:{}),...(physical?{stockBasis:"physical"}:{})});
  }
  return products;
}
function excel(X,tables,design,tr) {
  const workbook=X.utils.book_new();
  for (const [title,grid] of tables) {
    const logo=design?.logo && !workbook.SheetNames.length;
    const sheet=X.utils.aoa_to_sheet(grid.map(row=>row.map(safe)),{origin:logo?"A2":"A1"});
    sheet["!cols"]=grid[0].map((_,i)=>({wch:Math.min(48,Math.max(14,...grid.slice(0,200).map(row=>String(row[i] ?? "").length+3)))}));
    if(title===tr("Phieu","Slip") || title===tr("Mau","Template")) {
      sheet["!cols"]=[9,39,18,18,21,21].map(wch=>({wch}));
      sheet["!merges"]=[];
      const merge=(r,c,end)=>sheet["!merges"].push({s:{r,c},e:{r,c:end}});
      for(const [index,row] of grid.entries()){
        const r=index+Number(!!logo);
        if(row.length===1)merge(r,0,5);
        if(row.length===2){
          merge(r,0,1);merge(r,2,5);
          const cell=X.utils.encode_cell({r,c:1});
          if(sheet[cell]){sheet[X.utils.encode_cell({r,c:2})]=sheet[cell];delete sheet[cell];}
        }
      }
      sheet["!rows"]=grid.map((_,i)=>({hpt:i===0?28:22}));
      if(logo)sheet["!rows"].unshift({hpt:44});
    } else if (grid.length>1) sheet["!autofilter"]={ref:sheet["!ref"]};
    for (const [address,c] of Object.entries(sheet)) if (c.t==="n" && c.v>=1000 && Number.isInteger(c.v)) sheet[address].z="#,##0";
    X.utils.book_append_sheet(workbook,sheet,title);
  }
  return brandOffice(X,X.write(workbook,{type:"array",bookType:"xlsx"}),design);
}
export function exportPrices(X,shop,language="vi") {
  const tr=documentText({language});
  // The next shift starts with physical stock. Reimporting this shift must not deduct sales twice.
  const tracked=shop?.inventoryEnabled!==false && shop?.products?.some(p=>p.onHand!==undefined);
  const header=[tr("Tên hàng","Item"),tr("Đơn giá","Unit price"),tracked?tr("Tồn kho","Stock"):tr("Tồn đầu ca","Opening stock"),tr("Đơn vị","Unit")];
  return excel(X,[[tr("Bang gia","Prices"),[header,...(shop?(shop.products??[]).map(p=>[p.name,p.price,tracked?(p.onHand??p.limit):p.limit,unitLabel(p.unit,1,tr)||""]): [[tr("Cơm chiên","Fried rice"),50000,100,tr("suất","portion")],[tr("Xoài cát","Mango"),48000,50,"kg"]])]]],null,tr);
}
const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
function slipWord(rows,tr){
  const format=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
  const para=(value,bold=false,align="left",size=21)=>'<w:p><w:pPr><w:spacing w:before="30" w:after="65"/><w:jc w:val="'+align+'"/></w:pPr><w:r><w:rPr>'+
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>'+(bold?'<w:b/>':'')+'<w:sz w:val="'+size+'"/></w:rPr><w:t>'+escape(String(value))+'</w:t></w:r></w:p>';
  const start=rows.indexOf(tr(columns,englishColumns)),end=rows.findIndex(row=>row[0]===tr("Cộng tiền hàng","Subtotal") && row.length===2);
  const before=rows.slice(1,start).filter(row=>row[1]).map(([a,b])=>para(a+" · "+b)).join("");
  const sizes=[560,3300,870,1190,1550,1850];
  const table='<w:tbl><w:tblPr><w:tblW w:w="9320" w:type="dxa"/><w:tblBorders>'+
    ["top","left","bottom","right","insideH","insideV"].map(side=>'<w:'+side+' w:val="single" w:sz="4" w:color="AAB9BF"/>').join("")+
    '</w:tblBorders></w:tblPr><w:tblGrid>'+sizes.map(n=>'<w:gridCol w:w="'+n+'"/>').join("")+'</w:tblGrid>'+
    rows.slice(start,end).map((r,i)=>'<w:tr><w:trPr><w:cantSplit/>'+(i?"":'<w:tblHeader/>')+'</w:trPr>'+r.map((v,j)=>
      '<w:tc><w:tcPr><w:tcW w:w="'+sizes[j]+'" w:type="dxa"/></w:tcPr>'+para(typeof v==="number"?v.toLocaleString(tr("vi-VN","en-US")):v,!i,j>2?"right":"left",19)+'</w:tc>').join("")+'</w:tr>').join("")+'</w:tbl>';
  const after=rows.slice(end,-2).map(r=>para(r.map(v=>typeof v==="number"?format(v):v).join(" · "),r[0]===tr("Tổng cộng","Total"))).join("");
  return para(rows[0][0],true,"center",32)+before+table+after+para(rows.at(-2).join("     ·     "),true,"center",19)+para(tr("(Ký, ghi rõ họ tên)","(Signature and full name)"),false,"center",18);
}
function word(X,lines,rows,design,tr) {
  const zip=X.CFB.utils.cfb_new();
  const put=(name,xml)=>X.CFB.utils.cfb_add(zip,name,new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+xml));
  put("[Content_Types].xml",'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  put("_rels/.rels",'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  put("word/document.xml",'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+
    (rows?slipWord(rows,tr):lines.map((line,i)=>'<w:p><w:r><w:rPr>'+(i===0?'<w:b/><w:sz w:val="34"/>':'<w:sz w:val="23"/>')+'</w:rPr><w:t>'+escape(line)+'</w:t></w:r></w:p>').join(""))+
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>');
  return brandOffice(X,new Uint8Array(X.CFB.write(zip,{fileType:"zip",type:"array"})),design,true);
}
export function exportLedger(X,data,kind) {
  const tr=documentText(data);
  const labels={missing:tr("Chờ bổ sung","Missing details"),quote:tr("Chờ khách chốt","Awaiting confirmation"),review:tr("Cần duyệt","Needs review"),kitchen:tr("Đang chuẩn bị","Preparing"),shipping:tr("Chờ giao hoặc lấy","Ready for handoff"),done:tr("Đã hoàn tất","Completed"),cancelled:tr("Đã hủy","Cancelled")};
  const cashNames={goods:tr("Tiền hàng đã hoàn tất","Product sales"),fees:tr("Phí giao đã hoàn tất","Delivery fees on completed orders"),gross:tr("Tổng giá trị đơn xong","Completed order value"),verified:tr("Tiền đã đối soát cho đơn hoàn tất","Verified receipts on completed orders"),unsettled:tr("Còn phải thu cuối kỳ","Closing receivables"),advances:tr("Đã nhận trước trên đơn mở","Deposits on open orders"),cod:tr("Đang giao cần thu hộ","To collect on delivery"),refund:tr("Đơn hủy cần kiểm tra hoàn tiền","Refunds due on cancelled orders"),opening:tr("Nợ đầu kỳ","Opening balance"),issued:tr("Nợ phát sinh","New receivables"),recovered:tr("Đã thu nợ","Debt collected"),received:tr("Tiền nhận trong kỳ","Received this period"),adjustment:tr("Điều chỉnh thu","Payment adjustments"),returned:tr("Đã hoàn trong kỳ","Refunded this period"),net:tr("Thu ròng trong kỳ","Net receipts")};
  const format=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
  const d=data.design;
  const textLines=rows=>rows.map(r=>r.map(x=>typeof x==="number"?x.toLocaleString(tr("vi-VN","en-US")):x).join(" · "));
  if(data.slip) {
    const rows=slipRows(data);
    if(d?.rows && kind==="docx")return word(X,textLines(rows),null,d,tr);
    if(kind==="docx")return word(X,[],rows,d,tr);
    if(kind==="txt")return new TextEncoder().encode("\ufeff"+rows.map(r=>r.map(x=>typeof x==="number"?x.toLocaleString(tr("vi-VN","en-US")):x).join(" · ")).join("\r\n"));
    return excel(X,[[tr("Phieu","Slip"),rows]],d,tr);
  }
  const {accounts,totals}=data;
  const metrics=Object.entries(cashNames).filter(([k])=>Number.isSafeInteger(totals[k]));
  const period=data.label || tr("Toàn bộ thời gian","All time");
  const note=data.receipt?tr("Thời gian trên phiếu là thời điểm xuất.","The timestamp is the export time."):accounts.some(a=>a.legacy)?tr("Ngày ghi nhận từ sổ cũ là ước tính.","Dates on migrated records are estimates."):"";
  const lines=[tr("Sổ vận hành","Business ledger"),period,data.asOf,totals.finished+tr(" đơn hoàn tất"," completed orders"),...metrics.map(([k,name])=>name+" · "+format(totals[k])),
    data.receipt?tr("Phiếu đối chiếu theo dữ liệu đang xem.","For reconciliation against the displayed data."):tr("Tiền thu do chủ xác nhận. Đối chiếu sao kê riêng. Chi tiết gồm cả nợ chuyển kỳ.","Receipts are confirmed by the owner. Check bank statements separately. Details include older balances."),...(note?[note]:[])];
  const summary=[[tr("Tài khoản","Account"),tr("Đơn xong","Completed orders"),...metrics.map(([,name])=>name)]];
  const rows=[[tr("Tài khoản","Account"),tr("Mã đơn","Order ID"),tr("Trạng thái","Status"),tr("Giá trị đơn","Order value"),tr("Phí giao","Delivery fees"),tr("Đã nhận trước","Deposit"),tr("Đã thu thêm","Additional payments"),tr("Còn thu đơn xong","Outstanding on completed orders"),tr("Cần kiểm tra hoàn","Check refund"),data.receipt?tr("Thời điểm xuất","Exported"):tr("Hoàn tất hoặc ghi sổ","Completed or posted"),tr("Ca","Shift"),tr("Mã khách nội bộ","Customer reference"),tr("Cập nhật","Updated")]];
  const items=[[tr("Tài khoản","Account"),tr("Mã đơn","Order ID"),tr("Hàng hóa","Item"),tr("Đơn vị","Unit"),tr("Số lượng","Quantity"),tr("Đơn giá","Unit price"),tr("Thành tiền","Amount")]];
  const shifts=[[tr("Tài khoản","Account"),tr("Chốt ca","Shift closed"),tr("Số đơn","Orders"),tr("Tiền hàng","Goods"),tr("Phí giao","Delivery fees"),tr("Đã thu khi chốt","Received at close"),tr("Nợ khi chốt","Due at close")]];
  for(const a of accounts) {
    const channel="Zalo · "+shopLabel(a.slot,tr)+" · "+a.name+(a.book?" · "+a.book.slice(0,8):"");
    const t=a.summary;
    lines.push("",channel+" · "+t.finished+tr(" đơn xong · Đã thu "," completed orders · Received ")+format(t.verified)+tr(" · Còn thu "," · Balance due ")+format(t.unsettled));
    summary.push([channel,t.finished,...metrics.map(([k])=>t[k])]);
    for(const c of a.closed) shifts.push([channel,c.time,c.count,c.gross-c.fees,c.fees,c.verified,c.gross-c.verified]);
    for(const o of a.orders) {
      const phase=o.hold?tr("Cần duyệt","Needs review"):o.refunded?tr("Đã hoàn tiền","Refunded"):o.dispatched && o.phase==="shipping"?tr("Đang giao","Out for delivery"):labels[o.phase],paid=(o.paid||0)+(o.settled||0);
      const priced=["quote","kitchen","shipping","done"].includes(o.phase);
      rows.push([channel,o.id,phase,priced?o.total:null,priced?o.fee:null,o.paid||0,o.settled||0,
        o.phase==="done"?o.total-paid:0,o.phase==="cancelled" && !o.refunded?paid:0,o.time,o.shift==="Chưa chốt ca"?tr("Chưa chốt ca","Open shift"):o.shift,o.party||"",o.posted||o.time]);
      for(const i of o.items) items.push([channel,o.id,i.name,unitLabel(i.unit,1,tr)||"",i.count||null,i.price,priced?Math.round(i.count*1000)*i.price/1000:null]);
      lines.push(o.id+" · "+o.time+" · "+phase+(priced?" · "+format(o.total):"")+(paid?tr(" · Đã nhận "," · Received ")+format(paid):"")+(o.due?tr(" · Còn thu "," · Balance due ")+format(o.due):""));
      if (o.items.length) lines.push(o.items.map(i=>(i.count?i.count.toLocaleString(tr("vi-VN","en-US")):"?")+(i.unit?" "+unitLabel(i.unit,i.count,tr):"")+" "+i.name+" × "+format(i.price)).join(", "));
    }
  }
  const custom=d?[[d.title],[period],...(d.rows || metrics.map(([k,name])=>[name,totals[k]])),...(d.note?[[d.note]]:[]),[tr("Bản đối chiếu nội bộ","Internal reconciliation")]]:null;
  const output=d?.rows?textLines(custom):d?[d.title,...lines.slice(1),d.note]:lines;
  if (kind==="docx") return word(X,output,null,d,tr);
  if (kind==="txt") return new TextEncoder().encode("\ufeff"+output.join("\r\n"));
  return excel(X,[...(d?[[tr("Mau","Template"),custom]]:[]),[tr("Tong hop","Summary"),summary],[tr("Chi tiet don","Orders"),rows],[tr("Mat hang","Items"),items],[tr("Ca da chot","Closed shifts"),shifts],
    [tr("Doi soat","Reconciliation"),[[tr("Ngày lập","Prepared on"),data.asOf],[tr("Kỳ báo cáo","Reporting period"),period],...(note?[[tr("Ghi nhận","Notes"),note]]:[]),[tr("Số đơn hoàn tất","Completed orders"),totals.finished],...metrics.map(([k,label])=>[label,totals[k]])]]],d,tr);
}
