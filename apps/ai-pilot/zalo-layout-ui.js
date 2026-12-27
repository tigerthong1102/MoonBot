import {shopText as tr} from "./zalo-language.js";
import {blankLayout,example,layoutFields,logoHeight,logoWidth,present,values} from "./zalo-layout.js";
import {columns,englishColumns,slipItems,slipRows} from "./zalo-voucher.js";

const add=(parent,tag,text="")=>{
  const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;
};
function button(parent,title,fn){
  const el=add(parent,"button",title);el.className="ui-button";el.type="button";el.onclick=fn;return el;
}
function canvas(raw){
  const out=document.createElement("canvas");
  out.width=logoWidth;out.height=logoHeight;
  if(raw){
    const pixels=Uint8ClampedArray.from(atob(raw),c=>c.charCodeAt(0));
    out.getContext("2d").putImageData(new ImageData(pixels,logoWidth,logoHeight),0,0);
  }
  return out;
}
async function loadLogo(file){
  if(!file || file.size>4*1024*1024 || !["image/png","image/jpeg","image/webp"].includes(file.type))throw Error();
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if(!(bytes[0]===137 && bytes[1]===80 || bytes[0]===255 && bytes[1]===216 || String.fromCharCode(...bytes.slice(8))==="WEBP"))throw Error();
  const image=await createImageBitmap(file);
  try{
    if(image.width*image.height>20000000)throw Error();
    const ctx=canvas().getContext("2d"),ratio=Math.min(logoWidth/image.width,logoHeight/image.height);
    const w=image.width*ratio,h=image.height*ratio;
    ctx.drawImage(image,(logoWidth-w)/2,(logoHeight-h)/2,w,h);
    const pixels=ctx.getImageData(0,0,logoWidth,logoHeight).data;
    return btoa(String.fromCharCode(...pixels));
  }finally{image.close();}
}
const table=data=>[tr(columns,englishColumns),...slipItems(data)];
export function layoutEditor({parent,api,s,order,kind,sample,reset}) {
  const box=add(parent,"details");box.className="zalo-layout";
  add(box,"summary",tr("Chỉnh mẫu và logo","Customize template and logo"));
  const status=add(box,"small");status.setAttribute("role","status");
  const form=add(box,"div");
  const drafts=new Map();
  const context=()=>order?{kind:kind(),slot:s.slot,thread:s.thread}:{kind:"report",book:s?.book};
  let serial=0,reading=false,refresh;
  const call=async b=>(await api("zalo-shop",b)).json();
  function draw(){
    const key=context().kind,draft=drafts.get(key);
    if(!draft)return;
    const f=draft.layout;
    form.replaceChildren();
    const text=key==="sale"?tr("phiếu bán hàng","sales slip"):key==="delivery"?tr("phiếu giao hàng","delivery slip"):tr("báo cáo","report");
    add(form,"p",tr("Chỉnh ","Customize ")+text+tr(" cho lần xuất này. Chỉ bấm lưu khi muốn dùng cho những lần sau."," for this export. Save only to reuse these settings."));
    const logo=add(add(form,"label",tr("Logo cửa hàng","Shop logo")),"input");
    logo.type="file";logo.accept="image/png,image/jpeg,image/webp";
    add(form,"small",tr("PNG, JPG hoặc WebP, tối đa 4 MB. Dùng logo bạn có quyền sử dụng.","PNG, JPG or WebP up to 4 MB. Use a logo you have rights to."));
    const clear=button(form,tr("Gỡ logo","Remove logo"),()=>{f.logo="";preview();});
    const input=(label,key,tag="input",max=65)=>{
      const x=add(add(form,"label",label),tag);x.maxLength=max;x.value=f[key];x.autocomplete="off";
      x.oninput=()=>{f[key]=x.value;preview();};return x;
    };
    const title=input(tr("Tiêu đề","Title"), "title");
    title.placeholder=key==="report"?tr("Doanh thu và công nợ","Sales and receivables"):key==="delivery"?tr("PHIẾU GIAO HÀNG","DELIVERY SLIP"):tr("PHIẾU BÁN HÀNG","SALES SLIP");
    const accent=input(tr("Màu nhấn trên PDF","PDF accent color"),"color");accent.type="color";accent.value=f.color;
    const align=add(add(form,"label",tr("Vị trí logo","Logo position")),"select");
    for(const [name,value] of [[tr("Trái","Left"),"left"],[tr("Giữa","Center"),"center"],[tr("Phải","Right"),"right"]])add(align,"option",name).value=value;
    align.value=f.align;align.onchange=()=>{f.align=align.value;preview();};
    input(tr("Lời nhắn cuối trang","Footer note"),"note","input",240);
    const edit=add(form,"details");
    add(edit,"summary",tr("Tự bố trí nội dung","Custom layout"));
    add(edit,"small",tr("Sửa, xóa hoặc đổi thứ tự từng dòng. Dấu | chia cột. Để trống để dùng bố cục chuẩn. Sổ và thông tin chuyển khoản không đổi.","Edit, delete or reorder lines. Separate columns with a vertical bar. Leave blank for the standard layout."));
    const body=input(tr("Nội dung mẫu","Template text"),"body","textarea",2400);body.rows=10;
    const insert=(line)=>{
      if(!body.value && !line)body.value=example(order,tr("vi","en"));
      else if(line)body.setRangeText(line,body.selectionStart,body.selectionEnd,"end");
      f.body=body.value;body.focus();preview();
    };
    button(edit,tr("Điền bố cục gợi ý","Insert suggested layout"),()=>insert("")).disabled=!!f.body;
    const field=add(add(edit,"label",tr("Chèn dữ liệu từ sổ","Insert ledger field")),"select");
    add(field,"option",tr("Chọn trường","Choose field")).value="";
    const labels={ngay:tr("Ngày","Day"),tien_hang:tr("Tiền hàng","Goods"),phi_giao:tr("Phí giao","Delivery fees"),tong:tr("Tổng cộng","Total"),da_thu:tr("Đã nhận","Received"),con_thu:tr("Còn phải thu","Payment due"),
      ma_don:tr("Mã đơn","Order ID"),so_phieu:tr("Số phiếu","Slip number"),ben_ban:tr("Tên bên bán","Seller name"),dia_chi:tr("Địa chỉ bên bán","Seller address"),mst:tr("MST bên bán","Seller tax ID"),ben_mua:tr("Tên bên mua","Buyer name"),dia_chi_mua:tr("Địa chỉ bên mua","Buyer address"),mst_mua:tr("MST bên mua","Buyer tax ID"),bang_chu:tr("Số tiền bằng chữ","Amount in words"),hang_hoa:tr("Bảng hàng hóa","Item table"),
      ky:tr("Kỳ báo cáo","Reporting period"),cua_hang:tr("Cửa hàng","Shop"),so_don:tr("Số đơn","Order count"),da_hoan:tr("Đã hoàn","Refunded"),thu_rong:tr("Thu ròng","Net receipts"),no_dau:tr("Nợ đầu kỳ","Opening balance")};
    for(const name of Object.keys(values(sample())))add(field,"option",labels[name]).value=name;
    field.onchange=()=>{if(field.value)insert(field.value==="hang_hoa"?"\n{{hang_hoa}}\n":"{{"+field.value+"}}");field.value="";};
    const card=add(form,"div");card.className="zalo-proof";card.setAttribute("aria-label",tr("Xem trước nội dung","Preview"));
    function preview(){
      reset();card.replaceChildren();clear.hidden=!f.logo;status.textContent="";
      try{
        const data=present(sample(),f,null,table);
        if(f.logo){const wrap=add(card,"div");wrap.className="zalo-logo-"+f.align;wrap.append(canvas(f.logo));}
        const head=add(card,"strong",f.title || title.placeholder);
        head.style.borderBottom="3px solid "+f.color;
        const rows=data.design?.rows || (data.slip?slipRows(data).slice(1,-3):present(data,{body:example(false,tr("vi","en"))},null,table).design.rows);
        const fmt=v=>typeof v==="number"?v.toLocaleString(tr("vi-VN","en-US")):v;
        for(const row of rows){
          if(row.length===6 && row.every((v,i)=>v===tr(columns,englishColumns)[i]))continue;
          const line=add(card,"div");
          if(row.length===6 && typeof row[5]==="number"){
            add(line,"div",row[0]+". "+row[1]);
            const product=add(line,"div");product.className="zalo-proof-row";
            add(product,"span",[fmt(row[3]),row[2],"×",fmt(row[4])].filter(Boolean).join(" "));
            add(product,"b",fmt(row[5]));
          }else if(row.length===2 && typeof row[1]==="number"){
            line.className="zalo-proof-row";add(line,"span",row[0]);add(line,"b",fmt(row[1]));
          }else line.textContent=row.map(fmt).join(" · ");
        }
        if(data.design?.note)add(card,"p",data.design.note);
        if(data.slip)add(card,"small",data.slip.warning);
        return true;
      }catch{status.textContent=tr("Kiểm tra trường dữ liệu, số cột và thông tin trên phiếu.","Check fields, columns and slip details.");return false;}
    }
    logo.onchange=async()=>{
      const file=logo.files?.[0];logo.value="";if(!file)return;
      const n=++serial;reading=true;form.inert=true;status.textContent=tr("Đang đọc logo…","Reading logo…");reset();
      try{const raw=await loadLogo(file);if(n===serial && box.isConnected){f.logo=raw;preview();}}
      catch{if(n===serial)status.textContent=tr("Không đọc được logo. Chọn ảnh PNG, JPG hoặc WebP nhỏ hơn 4 MB.","Choose a PNG, JPG or WebP image smaller than 4 MB.");}
      finally{if(n===serial){reading=false;form.inert=false;}}
    };
    const target=order?s.name:s?.book?s.accounts[0].name:tr("tất cả cửa hàng","all shops");
    add(form,"small",tr("Mẫu lưu cho ","Saved settings for ")+target+tr(" sẽ dùng trên các thiết bị cùng tài khoản. Không nhập thông tin riêng của khách vào mẫu dùng chung."," will sync across devices on this account. Keep private data out of templates."));
    refresh=preview;
    const result=add(form,"small");result.setAttribute("role","status");
    button(form,tr("Lưu mẫu cho lần sau","Save for next time"),async()=>{
      if(reading || !preview())return;
      const n=++serial;reading=true;form.inert=true;
      try{
        const res=await call({action:"saveLayout",...context(),consent:true,revision:draft.revision,layout:layoutFields(f)});
        if(!Number.isSafeInteger(res.revision))throw Error();
        draft.revision=res.revision;result.textContent=tr("Đã lưu mẫu cho ","Template saved for ")+target+".";
      }catch{result.textContent=tr("Chưa lưu được. Mẫu có thể đã đổi ở máy khác. Mở lại sổ để kiểm tra.","The template may have changed on another device. Reopen the ledger to check.");}
      finally{if(n===serial){form.inert=false;reading=false;}}
    });
    button(form,tr("Khôi phục mẫu gốc","Restore default template"),()=>{draft.layout=blankLayout();draw();status.textContent=tr("Đã đặt lại cho lần xuất này. Bấm lưu để khôi phục trên mọi thiết bị.","Reset for this export. Save to restore the template on all devices.");});
    preview();
  }
  async function open(){
    const n=++serial,scope=context();
    refresh=undefined;form.replaceChildren();form.inert=false;status.textContent="";reading=false;
    if(!box.open)return;
    if(!drafts.has(scope.kind)){
      reading=true;status.textContent=tr("Đang mở mẫu…","Opening template…");
      try{
        const {revision,layout}=await call({action:"readLayout",...scope});
        if(n!==serial || !box.isConnected)return;
        drafts.set(scope.kind,{revision,layout:layoutFields(layout)});
      }catch{if(n===serial)status.textContent=tr("Chưa mở được mẫu. Đóng rồi mở lại để thử.","Close and reopen to try again.");return;}
      finally{if(n===serial)reading=false;}
    }
    if(n===serial)try{draw();}catch{status.textContent=tr("Kiểm tra thông tin bên mua rồi mở lại mẫu.","Check buyer details and reopen the template.");}
  }
  box.ontoggle=open;
  if(order){
    parent.querySelector("select").addEventListener("change",open);
    parent.addEventListener("input",event=>{if(!box.contains(event.target) && event.target.tagName==="INPUT")refresh?.();});
    parent.addEventListener("toggle",event=>{if(!box.contains(event.target))refresh?.();},true);
  }
  return async data=>{
    if(reading)throw Error("layout_busy");
    const scope=context(),draft=drafts.get(scope.kind);
    const saved=await call({action:"readLayout",...scope});
    if(draft && draft.revision!==saved.revision)throw Error("layout_changed");
    const layout=layoutFields(draft?.layout ?? saved.layout);
    return present(data,layout,layout.logo?canvas(layout.logo).toDataURL("image/png"):null,table);
  };
}
