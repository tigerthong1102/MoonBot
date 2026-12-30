import {shopText as tr} from "./zalo-language.js";
const size=384;
function add(parent,tag,text="") {
  const e=document.createElement(tag);
  e.textContent=text;parent.append(e);return e;
}
function action(parent,text,fn) {
  const b=add(parent,"button",text);
  b.type="button";b.className="ui-button";b.onclick=fn;return b;
}
export function transferImage(bits) {
  const bytes=atob(bits);
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=size;
  canvas.className="zalo-qr";
  canvas.setAttribute("role","img");
  canvas.setAttribute("aria-label",tr("VietQR chuyển khoản · kiểm tra người nhận trước khi thanh toán","VietQR bank transfer · Verify the recipient before paying"));
  const ctx=canvas.getContext("2d");
  const pixels=ctx.createImageData(size,size);
  pixels.data.fill(255);
  for(let i=0;i<size*size;i++)if(!(bytes.charCodeAt(i>>3)&(128>>(i&7))))pixels.data.fill(0,i*4,i*4+3);
  ctx.putImageData(pixels,0,0);
  return canvas;
}
async function raster(file) {
  if(!file || file.size>5*1024*1024 || !["image/png","image/jpeg","image/webp"].includes(file.type))throw Error("image");
  const image=await createImageBitmap(file);
  try {
    if(typeof BarcodeDetector==="function"){
      const codes=await (async()=>new BarcodeDetector({formats:["qr_code"]}).detect(image))().catch(()=>[]);
      if(codes.length>1)throw Error("ambiguous");
      if(codes.length===1 && codes[0].rawValue)return {decoded:codes[0].rawValue};
    }
    const canvas=document.createElement("canvas");
    canvas.width=canvas.height=size;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";ctx.fillRect(0,0,size,size);
    const scale=size/Math.max(image.width,image.height),w=scale*image.width,h=scale*image.height;
    ctx.drawImage(image,(size-w)/2,(size-h)/2,w,h);
    const pixels=ctx.getImageData(0,0,size,size).data,bytes=new Uint8Array(size*size/8);
    for(let i=0;i<size*size;i++) {
      const k=i*4;
      if(299*pixels[k]+587*pixels[k+1]+114*pixels[k+2]>127000)bytes[i>>3]|=128>>(i&7);
    }
    return {bits:btoa(String.fromCharCode(...bytes))};
  } finally {image.close();}
}
export function slipPaymentNote(s,o) {
  return [o.paymentCode,s.payment.note].filter(Boolean).join(" ");
}
export function eligibleQr(s,o) {
  const due=o.total-(o.paid||0)-(o.settled||0);
  return s.phase==="active" && s.payment && !o.skipQr && !o.hold && !o.contactExpired && due>0 && due<500000000;
}
export function paymentPanel(parent,s,request,api) {
  if(s.phase!=="active" && !s.payment)return;
  const box=add(parent,"details");
  add(box,"summary",tr("QR chuyển khoản · ","Bank transfer QR · ")+(s.payment?tr("Bật","On"):tr("Tắt","Off")));
  add(box,"p",tr("Khi đơn hoàn tất và còn phải thu, Ken gửi riêng cho khách một ảnh QR kèm số tiền và mã đơn. Khách tự nhập số tiền và nội dung. Bạn kiểm tra tiền về trước khi ghi nhận.","When a completed order has a balance, Ken sends a QR image privately to the customer. Verify the bank transaction before recording payment."));
  if(s.payment)action(box,tr("Tắt và xóa QR","Turn off and remove QR"),()=>request("paymentQr",{authority:s.authority,enabled:false,consent:true}));
  if(s.phase!=="active")return;
  const file=add(add(box,"label",s.payment?tr("Đổi ảnh VietQR","Replace VietQR image"):tr("Chọn ảnh VietQR từ ngân hàng","Choose a VietQR image from your bank")),"input");
  file.type="file";file.accept="image/png,image/jpeg,image/webp";
  add(box,"small",tr("Chọn ảnh cắt sát mã chuyển vào tài khoản, chưa ghi sẵn số tiền hay nội dung. PNG, JPG hoặc WebP đến 5 MB.","Crop to the transfer QR code. Use a static code with no preset amount or note."));
  const status=add(box,"p");
  status.setAttribute("role","status");
  const picture=add(box,"div");
  const note=add(add(box,"label",tr("Ghi chú thanh toán (tùy chọn)","Payment note (optional)")),"input");
  note.maxLength=90;note.placeholder=tr("Ví dụ Bep May","Example MayShop");note.value=s.payment?.note || "";
  const example=add(box,"p");
  const label=add(box,"label");
  label.className="zalo-consent";
  const consent=add(label,"input");consent.type="checkbox";
  label.append(tr("Tôi đã quét thử mã bên trên và kiểm tra đúng người nhận.","I scanned this code and verified the recipient."));
  let bits=s.payment?.bits,sequence=0;
  const save=action(box,s.payment?tr("Lưu thay đổi","Save changes"):tr("Bật QR thanh toán","Enable payment QR"),()=>{
    if(consent.checked && bits)void request("paymentQr",{authority:s.authority,enabled:true,consent:true,bits,note:note.value.trim()});
  });
  const refresh=()=>{
    example.textContent=tr("Ví dụ nội dung chuyển khoản · DH001 ","Example transfer note · DH001 ")+[s.paymentCode,note.value.trim()].filter(Boolean).join(" ");
    save.disabled=!bits || !consent.checked;
  };
  const preview=()=>{
    picture.replaceChildren();if(bits)picture.append(transferImage(bits));
    consent.checked=false;refresh();
  };
  note.oninput=refresh;consent.onchange=refresh;
  file.onchange=async()=>{
    const job=++sequence;
    bits=undefined;preview();status.textContent=tr("Đang kiểm tra VietQR…","Checking VietQR…");
    try {
      const source=await raster(file.files[0]);
      if(job!==sequence || !box.isConnected)return;
      const response=await api("zalo-shop",{action:"previewPaymentQr",authority:s.authority,slot:s.slot,thread:s.thread,revision:s.revision,...source});
      const result=await response.json();
      if(job!==sequence || !box.isConnected)return;
      if(!result.bits)throw Error("invalid");
      bits=result.bits;preview();
      status.textContent=tr("Quét thử mã này trong ứng dụng ngân hàng. Chưa cần chuyển tiền.","Scan this code with your banking app. No transfer is needed.");
    } catch(error) {
      if(job===sequence)status.textContent=error.code==="shop_changed"?tr("Đơn vừa thay đổi. Đóng mục này và tải lại.","This order changed. Close and refresh."):tr("Chưa đọc được mã. Chọn ảnh VietQR tĩnh rõ nét và không đặt sẵn số tiền.","Use a clear static VietQR code without a preset amount or note.");
    }
  };
  preview();
}
