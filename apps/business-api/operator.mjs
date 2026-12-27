import {createHash,randomBytes,randomInt} from "node:crypto";
import {manualPrint} from "./print-jobs.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
const paired=(p,e)=>p && p.sender===e.senderId && p.chat===e.conversationId;
export function cashierView(data,now){
  return {paired:!!data.operator,challenge:data.counterLink?.until>now && !!data.counterLink.candidate};
}
export function cashier(data,b,now){
  if(b.consent!==true)return;
  if(b.action==="cashierForget"){
    delete data.operator;delete data.counterLink;
    return {changed:true};
  }
  if(b.action==="cashierInvite" && !data.operator){
    const code="/ken-in "+randomBytes(16).toString("hex");
    data.counterLink={digest:hash(code),at:now,until:now+300000};
    return {changed:true,code};
  }
  const pairing=data.counterLink;
  if(b.action!=="cashierPair" || !pairing?.candidate || now>=pairing.until || data.operator ||
    typeof b.candidate!=="string" || !/^\d{6}$/.test(b.candidate) || pairing.attempts>=5)return;
  if(hash(b.candidate)!==pairing.pin){
    if(++pairing.attempts>=5)delete data.counterLink;
    return {changed:true};
  }
  data.operator={...pairing.candidate,at:now};
  delete data.counterLink;
  return {changed:true};
}
export function operatorEvent(data,e,received,now,answer,record){
  const {counterLink:link,operator}=data;
  const text=e.text.trim();
  const after=t=>[received,e.timestamp].every(v=>Number.isSafeInteger(v)&&v>t&&v>=now-300000&&v<=now+60000);
  if(text.startsWith("/ken-in ")){
    if(!link || link.candidate || operator || link.until<=now || !after(link.at) || hash(text)!==link.digest ||
      Object.values(data.roles||{}).some(r=>r.sender===e.senderId || r.chat===e.conversationId))return false;
    const pin=String(randomInt(100000,1000000));
    link.candidate={sender:e.senderId,chat:e.conversationId};
    link.pin=hash(pin);link.attempts=0;
    answer("Nhập "+pin+" trong mục Máy in để xác nhận quyền in. Mã hết hạn sau 5 phút. Không chia sẻ mã này.");
    return true;
  }
  const command=/^\/?(?:in|print)(?: (?:phiếu|phieu|đơn|don))? (DH\d{3,12})$/iu.exec(text);
  if(!command)return;
  if(!paired(operator,e)||!after(operator.at))return false;
  const order=command[1].toUpperCase();
  const queued=data.printer && after(data.printer.at) && manualPrint(data,order,now);
  if(queued)record(data.book.orders.find(o=>o.id===order));
  answer(queued?"Đã xếp in "+order+".":"Chưa xếp in. Kiểm tra đơn, phiếu đã gửi và kết nối máy in.");
  return true;
}
