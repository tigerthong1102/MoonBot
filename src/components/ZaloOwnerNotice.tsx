import { BellRing, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { snoozedUntil } from "@/lib/bot-notification-snooze";
import { finishedNotificationsEnabled, notificationSoundsEnabled } from "@/lib/notification-preferences";
import { activeLocale } from "@/lib/i18n";
import { request, type ZaloAttention } from "@/lib/zalo-shop-client";

const reasons = {
  payment: ["Kiểm tra tiền khách báo đã chuyển", "Verify a reported payment"],
  refund: ["Kiểm tra khoản cần hoàn", "Review a pending refund"],
  order: ["Đơn hàng cần bạn kiểm tra", "Review an order"],
  question: ["Khách đang chờ bạn trả lời", "A customer needs your help"],
};

const topics = {
  answerReview: ["Chưa rõ khách đã nhận câu trả lời. Kiểm tra để tiếp tục gửi tin.", "Reply delivery is unclear. Check it to resume sending."],
  sendLimit: ["Hết lượt gửi. Kiểm tra đơn đang chờ báo khách.", "Sending limit reached. Check the order awaiting a reply."],
  parking: ["Khách hỏi chỗ đậu xe. Bạn xác nhận giúp Ken.", "The customer asks about parking. Please confirm."],
  price: ["Khách cần báo giá. Bạn xác nhận giá giúp Ken.", "The customer needs a quote. Please confirm the price."],
  booking: ["Khách muốn đặt lịch. Bạn kiểm tra giờ trống.", "Booking request. Check availability."],
  support: ["Khách cần hỗ trợ. Bạn xem yêu cầu và trả lời.", "Support request. Review and reply."],
  payment: ["Khách hỏi thanh toán. Bạn kiểm tra giao dịch.", "Payment enquiry. Check the transaction."],
};
function summary(item:ZaloAttention) {
  const text=(item.kind==="question" || (item.kind==="order" && item.topic==="sendLimit")) && item.topic && Object.hasOwn(topics,item.topic)
    ?topics[item.topic as keyof typeof topics]:reasons[item.kind];
  return text[activeLocale()==="vi"?0:1];
}

// Keep only an opaque reference in memory. A lock screen never displays customer details.
let last: ZaloAttention | undefined;
function canNotify() {
  return typeof Notification!=="undefined" && Notification.permission==="granted" &&
    finishedNotificationsEnabled() && !snoozedUntil("ken");
}

export function ZaloOwnerNotice({web,review}:{web:boolean;review:(item:ZaloAttention)=>void}) {
  const [item,setItem]=useState<ZaloAttention>();
  const [accountRevision,setAccountRevision]=useState(0);
  const onReview=useRef(review);
  onReview.current=review;
  useEffect(()=>{
    const account=web?undefined:window.ogb?.personalAccount;
    let connected=false;
    let banner:Notification|undefined;
    const clear=()=>{banner?.close();banner=undefined;};
    const controller=new AbortController();
    const signal=controller.signal;
    let timer:number | undefined;
    let busy=false;
    let binding:string|undefined;
    const check=async()=>{
      if(busy || signal.aborted)return;
      busy=true;
      window.clearTimeout(timer);
      let delay=20000;
      try {
        if(document.hidden && (!connected || !canNotify())){delay=60000;return;}
        if(!binding){
          if(!web && !await account?.state?.()){delay=60000;return;}
          if(signal.aborted)return;
          const response=await request(web,{action:"identity"},signal);
          if(!response.ok)throw Error("session");
          binding=(await response.json()).binding;
          if(signal.aborted)return;
        }
        if(!binding)throw Error("account");
        const response=await request(web,{action:"attention",binding},signal);
        if(!response.ok)throw Error("session");
        const data=await response.json();
        if(signal.aborted)return;
        connected=!!data.connected;
        if(!connected)delay=300000;
        else if(document.hidden)delay=60000;
        if(connected && Number.isSafeInteger(data.count) && data.count>0 && typeof data.thread==="string" && typeof data.id==="string" && Object.hasOwn(reasons,data.kind)){
          const notice:ZaloAttention={id:data.id,kind:data.kind,thread:data.thread,count:data.count,binding,
            ...(typeof data.topic==="string"&&Object.hasOwn(topics,data.topic)?{topic:data.topic}:{})};
          const fresh=last?.binding!==binding || last.thread!==notice.thread || last.id!==notice.id ||
            last.kind!==notice.kind || last.topic!==notice.topic || last.count<notice.count;
          last=notice;
          if(fresh){
            clear();
            if((document.hidden || !document.hasFocus()) && canNotify()){
              try {
                const body=summary(notice);
                banner=new Notification("StartupBot · Zalo",{body,tag:"startupbot-zalo",silent:!notificationSoundsEnabled()});
                banner.onclick=()=>{
                  if(signal.aborted || last?.binding!==notice.binding)return;
                  window.focus();
                  onReview.current(notice);
                };
              } catch { /* Some mobile browsers only support service-worker notifications. */ }
            }
          }
          setItem(old=>old && old.id===notice.id && old.kind===notice.kind && old.topic===notice.topic && old.count===notice.count &&
            old.thread===notice.thread && old.binding===binding ? old : notice);
        }else {
          clear();
          if(last?.binding===binding)last=undefined;
          setItem(undefined);
        }
      } catch {
        if(signal.aborted)return;
        setItem(undefined);
        clear();
        binding=undefined;
        delay=60000;
      } finally {
        busy=false;
        if(!signal.aborted)timer=window.setTimeout(check,delay);
      }
    };
    const resume=()=>{if(!document.hidden)void check();};
    const off=account?.onChange?.(()=>{
      controller.abort();
      clear();
      if(last?.binding===binding)last=undefined;
      setItem(undefined);
      setAccountRevision(revision=>revision+1);
    });
    document.addEventListener("visibilitychange",resume);
    void check();
    return ()=>{
      off?.();
      controller.abort();
      clear();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",resume);
    };
  },[web,accountRevision]);
  if(!item)return null;
  return <div role="status" className="pointer-events-auto mx-auto mb-2 max-w-3xl">
    <button type="button" data-zalo-attention="" onClick={()=>review(item)}
      className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-hairline bg-control px-3 py-2 text-start text-base text-ink">
      <BellRing size={18} aria-hidden="true" className="shrink-0 text-danger"/>
      <span className="min-w-0 flex-1"><strong>Ken · Zalo · {item.count}</strong>{" · "}{summary(item)}</span>
      <ChevronRight size={18} aria-hidden="true" className="shrink-0"/>
    </button>
  </div>;
}
