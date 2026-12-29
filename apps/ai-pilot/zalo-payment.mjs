import { randomUUID } from "node:crypto";
import { crc32,deflateSync } from "node:zlib";
import QRCode from "qrcode-terminal/vendor/QRCode/index.js";
import {readTransferBitmap} from "./zalo-transfer-reader.mjs";
import { Fault } from "./fault.mjs";

const size=384,stride=size/8;
const invalid=()=>{throw new Fault(400,"invalid_payment_qr");};
function fields(bytes) {
  const parts=new Map();
  for(let i=0;i<bytes.length;) {
    const tag=bytes.subarray(i,i+2).toString(),len=bytes.subarray(i+2,i+4).toString();
    if(!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(len) || !Number(len) || parts.has(tag)) invalid();
    i+=4;
    if(i+Number(len)>bytes.length)invalid();
    parts.set(tag,bytes.subarray(i,i+Number(len)));i+=Number(len);
  }
  return parts;
}
function staticTransfer(code) {
  if(typeof code!=="string" || code.length>512 || !/^[ -~]+$/.test(code)) invalid();
  const bytes=Buffer.from(code),f=fields(bytes);
  if(f.get("00")?.toString()!=="01" || (f.has("01") && f.get("01").toString()!=="11") ||
      f.get("53")?.toString()!=="704" || f.get("58")?.toString()!=="VN" || !f.has("38") ||
      ["54","55","56","57"].some(k=>f.has(k)) || !/6304[A-F0-9]{4}$/i.test(bytes.toString())) invalid();
  const network=fields(f.get("38"));
  if(network.get("00")?.toString()!=="A000000727" || network.get("02")?.toString()!=="QRIBFTTA" || !network.has("01")) invalid();
  const account=fields(network.get("01"));
  if(!/^\d{6}$/.test(account.get("00")?.toString() || "") || !/^[a-z\d]{1,34}$/i.test(account.get("01")?.toString() || "")) invalid();
  if(f.has("62") && fields(f.get("62")).has("08"))invalid();
  let crc=0xffff;
  for(const byte of bytes.subarray(0,-4)) {
    crc^=byte<<8;
    for(let i=0;i<8;i++) crc=((crc&0x8000)?(crc<<1)^0x1021:crc<<1)&65535;
  }
  if(f.get("63")?.length!==4 || parseInt(f.get("63")?.toString(),16)!==crc || !/^[ -~]+$/.test(bytes.toString())) invalid();
  return bytes.toString();
}
// Only a single verified transfer payload leaves the shop. Never forward uploaded pixels.
export function renderTransfer(payload) {
  const qr=new QRCode(-1,0);
  qr.addData(payload);qr.make();
  const n=qr.getModuleCount(),scale=Math.floor(size/(n+8)),edge=Math.floor((size-scale*n)/2);
  const out=Buffer.alloc(size*stride,255);
  for(let y=0;y<n*scale;y++)for(let x=0;x<n*scale;x++){
    if(!qr.isDark(Math.floor(y/scale),Math.floor(x/scale)))continue;
    const i=(y+edge)*size+x+edge;
    out[i>>3]&=~(128>>(i&7));
  }
  return out.toString("base64");
}
export function paymentSettings(b) {
  if(b.consent!==true || typeof b.enabled!=="boolean") throw new Fault(409,"shop_consent");
  if(!b.enabled) return;
  if(typeof b.note!=="string" || b.note.length>90 || /[\p{C}\p{Zl}\p{Zp}]|https?:|www\./iu.test(b.note)) invalid();
  return {id:randomUUID(),bits:previewTransfer(b.bits),note:b.note.trim()};
}
export function previewTransfer(source,decoded) {
  if(decoded!==undefined && source===undefined)return renderTransfer(staticTransfer(decoded));
  if(typeof source!=="string" || source.length!==size*stride/3*4 || !/^[A-Za-z0-9+/]+$/.test(source)) invalid();
  const bits=Buffer.from(source,"base64");
  let text;
  try{text=readTransferBitmap(bits,size);}catch{invalid();}
  const payload=staticTransfer(text);
  return renderTransfer(payload);
}
function chunk(tag,bytes) {
  const type=Buffer.from(tag),length=Buffer.alloc(4),check=Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  check.writeUInt32BE(crc32(bytes,crc32(type)));
  return Buffer.concat([length,type,bytes,check]);
}
export function qrPng(bits) {
  const source=Buffer.from(bits,"base64"),pixels=Buffer.alloc((stride+1)*size);
  for(let i=0;i<size;i++) source.copy(pixels,i*(stride+1)+1,i*stride,(i+1)*stride);
  const header=Buffer.alloc(13);
  header.writeUInt32BE(size);header.writeUInt32BE(size,4);header[8]=1;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",header),chunk("IDAT",deflateSync(pixels)),chunk("IEND",Buffer.alloc(0))]);
}
export function paymentPhoto(row,item,recipient,ref,text) {
  const cfg=row.data.payment;
  if(!ref || cfg?.id!==ref || item.role!=="customer")return;
  const o=row.data.book.orders.find(x=>x.id===item.orderId);
  if(!o || o.skipQr || o.phase!=="done" || o.hold || o.contactExpired || JSON.parse(o.sender)[1]!==recipient) return;
  const due=o.total-(o.paid||0)-(o.settled||0);
  if(!Number.isSafeInteger(due) || due<=0 || due>=500000000)return;
  const reference=[o.id,o.paymentCode,cfg.note].filter(Boolean).join(" ");
  const caption=o.replyLanguage==="en"?[text,"Amount due "+due.toLocaleString("en-US")+" VND.",
    "Transfer reference: "+reference,
    "If you have already paid, do not pay again. Check the recipient and amount before confirming."].join("\n"):
    [text,"Số tiền cần chuyển "+due.toLocaleString("vi-VN")+" ₫.",
    "Nội dung chuyển khoản: "+reference,
    "Nếu bạn đã trả tiền mặt hoặc đã chuyển khoản, vui lòng không thanh toán lần nữa. Kiểm tra người nhận và số tiền trước khi xác nhận."].join("\n");
  return {caption,png:qrPng(cfg.bits)};
}
