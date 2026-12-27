import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, Plus, Printer, RefreshCw, Store, ReceiptText, X } from "lucide-react";
import { activeLocale, t } from "@/lib/i18n";
import { businessRequest, type AppKey, type Catalog, type Counter, type Inventory, type Proof, type Provider } from "@/lib/business-client";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { matchesCatalogSearch } from "../../shared/app-suggestions";

const tr=(vi:string,en:string)=>activeLocale()==="vi"?vi:en;
const money=(n:number)=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
const keys:AppKey[]=["printer","pos","kiotviet","sapo"];
function title(key:AppKey){
  return {printer:tr("Máy in","Printer"),pos:"POS",kiotviet:"KiotViet Retail",sapo:"Sapo Web"}[key];
}
const field="block w-full min-w-0 min-h-12 mt-1 rounded-xl border border-ink-secondary bg-app px-3 py-2 text-base text-ink";
const button="ui-button min-h-12 max-w-full whitespace-normal";
const blank:Inventory={links:[],sources:[]};
type Props={web:boolean;enabled:boolean;search:string;category:string|null;connected:boolean;initial?:string};
export function useBusinessApps({web,enabled,search,category,connected,initial}:Props){
  const [open,setOpen]=useState<AppKey|undefined>(()=>keys.find(k=>initial==="@counter-"+k));
  const [inventory,setInventory]=useState<Inventory>(blank);
  const [version,setVersion]=useState(0);
  const available=enabled && (web || !!window.ogb?.personalAccount?.businessApi);
  useEffect(()=>{
    if(!available)return;
    const c=new AbortController();
    const reset=()=>{c.abort();setOpen(undefined);setInventory(blank);setVersion(n=>n+1);};
    const off=window.ogb?.personalAccount?.onChange?.(reset);
    void businessRequest<{binding:string}>(web,"identity",{},c.signal)
      .then(({binding})=>businessRequest<Inventory>(web,"list",{binding},c.signal))
      .then(data=>{if(!c.signal.aborted)setInventory(data);}).catch(()=>{if(!c.signal.aborted)setInventory(blank);});
    return ()=>{c.abort();off?.();};
  },[available,version,web]);
  const linked=(key:AppKey)=>key==="printer"?inventory.sources.some(s=>s.printing):
    key==="pos"?inventory.links.length>0:inventory.links.some(s=>s.provider===key);
  const shown=available && (!category || ["sales and crm","productivity","business","finance"].includes(category.toLowerCase()))?
    keys.filter(key=>(!connected || linked(key)) && matchesCatalogSearch(title(key)+" "+(key==="printer"?"máy in printer phiếu receipt":"POS bán hàng sales"),search)):[];
  const close=useCallback(()=>{setOpen(undefined);setVersion(n=>n+1);},[]);
  return {count:available?keys.filter(linked).length:0,visible:shown.length>0,
    cards:available && <>
      {shown.length>0 && <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">{shown.map(key=>{
        const Icon=key==="printer"?Printer:key==="pos"?ReceiptText:Store;
        return <button key={key} type="button" data-native-card={key} aria-haspopup="dialog" onClick={()=>setOpen(key)}
          className="flex min-h-[64px] w-full min-w-0 items-center gap-3 rounded-xl px-2 py-2 text-start text-ink hover:bg-raised/40">
          <Icon size={24} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block font-semibold">{title(key)}</span>
            <span className="block text-ink-secondary">{tr("(Thử nghiệm)","(Beta)")}</span></span>
          <span className="flex min-h-12 max-w-[46%] items-center gap-1 rounded-full bg-control px-3 py-2 font-medium [overflow-wrap:anywhere]">
            {!linked(key) && <Plus size={16} aria-hidden="true" />}{linked(key)?tr("Quản lý","Manage"):t("connectors.action.connect")}</span>
        </button>;
      })}</div>}
      {open && <BusinessDialog web={web} initial={open} close={close}/>}
    </>};
}

export function BusinessDialog({web,initial,close}:{web:boolean;initial:AppKey;close:()=>void}){
  const ref=useRef<HTMLDivElement>(null);
  useModalDialog(ref,close,{cycleTab:true});
  const lifetime=useRef<AbortController|null>(null);
  const startup=useRef<Promise<void>|null>(null);
  const working=useRef(false),binding=useRef("");
  const [panel,setPanel]=useState(initial);
  const [data,setData]=useState<Inventory>(blank),[s,setShop]=useState<Counter>();
  const [provider,setProvider]=useState<Provider>(initial==="sapo"?"sapo":"kiotviet");
  const [catalog,setCatalog]=useState<Catalog>(),[proof,setProof]=useState<Proof>();
  const [canRemember,setCanRemember]=useState(false),[remember,setRemember]=useState(true);
  const [devices,setDevices]=useState<string[]>([]),[device,setDevice]=useState(""),[width,setWidth]=useState(80);
  const [order,setOrder]=useState(""),[branch,setBranch]=useState(0),[busy,setBusy]=useState(false);
  const [pin,setPin]=useState(""),[code,setCode]=useState(""),[notice,setNotice]=useState("");
  const [ready,setReady]=useState(false);
  const link=data.links.find(l=>l.provider===provider);
  const api=<T,>(action:string,params:Record<string,unknown>={})=>businessRequest<T>(web,action,{...params,binding:binding.current},lifetime.current?.signal);
  const scope={slot:s?.slot,thread:s?.thread,revision:s?.revision,authority:s?.authority};
  const destination={...scope,provider,...(provider==="kiotviet"?{branch}:{}),order,link:link?.id};
  const clear=()=>{setProof(undefined);setOrder("");setPin("");setCode("");};
  async function run(work:()=>Promise<void>){
    if(working.current)return;
    working.current=true;setBusy(true);setNotice("");
    try{await work();}catch(e){
      setProof(undefined);
      const reason=e instanceof Error?e.message:"";
      if(["account_changed","sign_in","unauthorized"].includes(reason)){
        binding.current="";setData(blank);setShop(undefined);setCatalog(undefined);clear();setReady(false);
        setNotice(tr("Hãy đăng nhập lại bằng tài khoản cửa hàng.","Sign in again with the shop account."));
      }else setNotice(["check_item","check_order"].includes(reason)?
        tr("Đối chiếu tên, đơn vị, giá và mã hàng. Chỉ chuyển số lượng nguyên.","Check name, unit, price and item code. Whole quantities only."):
        tr("Chưa xác nhận được. Kiểm tra kết nối và làm mới trước khi tiếp tục.","Unconfirmed. Check the connection and refresh before continuing."));
    }finally{working.current=false;setBusy(false);}
  }
  async function refresh(thread=s?.thread){
    const list=await api<Inventory>("list");
    const source=list.sources.find(x=>x.thread===thread)??list.sources.find(x=>!x.inboxOnly)??list.sources[0];
    setData(list);
    if(!list.links.some(l=>l.provider===provider) && panel==="pos" && list.links[0])setProvider(list.links[0].provider);
    setCatalog(undefined);setProof(undefined);setOrder("");setBranch(0);
    if(source?.thread!==s?.thread)clear();
    setShop(undefined);
    if(source)setShop(await api<Counter>("details",{slot:source.slot,thread:source.thread}));
    if(!web && panel==="printer"){
      const {devices,canRemember}=await api<{devices:string[];canRemember:boolean}>("devices");
      setCanRemember(canRemember);
      setDevices(devices);setDevice(old=>devices.includes(old)?old:devices.length===1?devices[0]!:"");
    }
  }
  async function initialize(){
    const identity=await api<{binding:string}>("identity");
    if(!identity.binding || binding.current && identity.binding!==binding.current)throw Error("account_changed");
    binding.current=identity.binding;await refresh();setReady(true);
  }
  useEffect(()=>{
    const c=new AbortController();lifetime.current=c;
    startup.current=Promise.resolve().then(async()=>{
      if(!c.signal.aborted)await run(initialize);
    });
    return ()=>c.abort();
  },[]);
  useEffect(()=>{
    if(!web)return;
    let sequence=0;
    const recheck=async()=>{
      const epoch=++sequence;
      const container=ref.current;
      if(!container)return;
      container.inert=true;container.style.visibility="hidden";
      if(document.hidden)return;
      try{
        // pageshow can arrive before the first identity response on a cold launch.
        if(!binding.current)await startup.current;
        if(epoch!==sequence || document.hidden)return;
        const expected=binding.current;
        const next=await api<{binding:string}>("identity");
        if(epoch!==sequence)return;
        if(!expected || next.binding!==expected || binding.current!==expected){close();return;}
        container.inert=false;container.style.visibility="";
      }catch{if(epoch===sequence)close();}
    };
    document.addEventListener("visibilitychange",recheck);
    window.addEventListener("pageshow",recheck);
    if(document.hidden)void recheck();
    return ()=>{
      sequence++;
      document.removeEventListener("visibilitychange",recheck);
      window.removeEventListener("pageshow",recheck);
    };
  },[web,close]);
  useEffect(()=>{
    if(!s || !ready || !["printer","pos"].includes(panel))return;
    const timer=setInterval(()=>{
      if(working.current || document.hidden || proof)return;
      const current=lifetime.current;
      void api<Counter>("details",{slot:s.slot,thread:s.thread}).then(next=>{
        if(!working.current && current && !current.signal.aborted)setShop(old=>old?.thread===next.thread && old.revision<=next.revision?next:old);
      }).catch(()=>{if(current && !current.signal.aborted && !working.current){binding.current="";setReady(false);setData(blank);setShop(undefined);setCatalog(undefined);clear();setNotice(tr("Mất kết nối. Hãy làm mới.","Connection lost. Refresh to continue."));}});
    },6000);
    return ()=>clearInterval(timer);
  },[s?.thread,panel,ready,!!proof]);
  function command(action:string,extra:Record<string,unknown>={}){
    void run(async()=>{
      const next=await api<Counter & {cancelled?:boolean}>(action,{...scope,...extra,consent:true});
      if(next.cancelled)return;
      setShop(next);setCode(next.code??"");setPin("");
      setNotice(action==="posPrint"?tr("Đã xếp in. Kiểm tra trạng thái tại quầy.","Queued. Check status at the counter."):action==="cashierPair" && !next.cashier?.paired?tr("Mã chưa đúng hoặc đã hết hạn.","Incorrect or expired code."):tr("Đã cập nhật.","Updated."));
    });
  }
  const openCatalog=async()=>{
    const next=await api<Catalog>("catalog",{provider,link:link?.id});
    setCatalog(next);setBranch(next.branches.length===1?next.branches[0]!.id:0);setProof(undefined);
  };
  function connect(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const form=e.currentTarget;
    const values=new FormData(form);
    form.reset();
    void run(async()=>{
      await api("connect",{store:String(values.get("store")).toLowerCase().trim(),provider,key:String(values.get("key")).trim(),
        secret:String(values.get("secret")).trim(),consent:true});
      await refresh();
      setNotice(tr("Đã kết nối và kiểm tra danh mục.","Connected and verified the catalog."));
    });
  }
  const printer=s?.printer;
  const eligible=s?.orders.filter(o=>o.phase==="kitchen" && o.pickup && !o.paid && !o.paymentReview && !o.hold && !o.transfer)??[];
  const printable=s?.orders.filter(o=>(!o.printState || ["missed","skipped"].includes(o.printState)) && !o.hold && !o.paymentReview && ["kitchen","shipping","done"].includes(o.phase))??[];
  const previous=s?.orders.filter(o=>o.printState==="submitted" && !o.hold && !o.paymentReview && ["kitchen","shipping","done"].includes(o.phase))??[];
  const [replacement,setReplacement]=useState("");
  useEffect(()=>setReplacement(""),[s?.thread]);
  const selection=(items:Counter["orders"])=><label>{tr("Đơn hàng","Order")}
    <select className={field} value={order} onChange={e=>{setOrder(e.target.value);setProof(undefined);}}>
      <option value="">{tr("Chọn đơn","Choose an order")}</option>
      {items.map(o=><option key={o.id} value={o.id}>{o.id} · {money(o.total)}</option>)}</select></label>;
  return createPortal(<div ref={ref} role="dialog" aria-modal="true" aria-labelledby="counter-title" tabIndex={-1}
    className="ui-scrim pointer-events-auto fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-6">
    <div className="ui-modal flex max-h-[90dvh] w-full max-w-lg flex-col gap-3 p-4 text-base text-ink [overflow-wrap:anywhere]">
      <div className="flex items-center gap-2">
        <h2 id="counter-title" className="min-w-0 flex-1 font-semibold">{title(panel)} <span className="inline-block font-normal text-ink-secondary">{tr("(Thử nghiệm)","(Beta)")}</span></h2>
        <button type="button" className={button} aria-label={tr("Làm mới","Refresh")} disabled={busy} onClick={()=>void run(initialize)}><RefreshCw size={18}/></button>
        <button type="button" className={button} aria-label={t("common.close")} onClick={close}><X size={18}/></button>
      </div>
      <div role="status" aria-live="polite">{busy?tr("Đang kiểm tra…","Checking…"):notice}</div>
      {ready && <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto px-1 pb-3">
        {(panel==="printer" || panel==="pos") && (data.sources.length?<label>{tr("Nhận đơn từ","Order source")}
          <select className={field} value={s?.thread??""} onChange={e=>{const value=e.target.value;void run(()=>refresh(value));}}>
            {data.sources.map((a,i)=><option value={a.thread} key={a.thread}>Zalo · {a.name}{data.sources.length>1?" · #"+(i+1):""}</option>)}</select></label>:
          <p>{tr("Kết nối Zalo trong danh sách ứng dụng để nhận đơn.","Connect Zalo under Apps to receive orders.")}</p>)}
        {s && !s.automatic && <p>{tr("Thêm bảng giá và bật nhận đơn trong Zalo trước.","Add a price list and enable ordering in Zalo first.")}</p>}
        {panel==="printer" ? <>
          <p>{tr("Giữ ứng dụng máy tính tại quầy mở. Sau khi ghép, bạn có thể điều khiển từ điện thoại và web.","Keep the desktop app open at the counter. After pairing, control it from your phone or the web.")}</p>
          {printer?.enabled?<><p>{tr("Đang chờ in ","Waiting to print ")}{printer.waiting} · {printer.remembered?tr("Đã ghi nhớ máy in","Printer remembered"):tr("Kết thúc ","Ends ")+new Date(printer.until).toLocaleString(activeLocale())}</p>
            {printer.online===false && <p role="alert">{tr("Chưa thấy máy tính tại quầy. Mở StartupBot trên máy đã ghép và kiểm tra các phiếu chờ.","Counter computer offline. Open StartupBot on the paired computer and check pending slips.")}</p>}
            {printer.last && <p>{printer.last.order} · {printer.last.state==="submitted"?tr("Đã gửi tới máy in","Sent to printer"):tr("Kiểm tra tại quầy","Check at the counter")}</p>}
            <button type="button" className={button} onClick={()=>command("posMode",{automatic:!printer.automatic})}>
              {printer.automatic?tr("Tắt tự in đơn mới","Turn off automatic printing"):tr("Bật tự in khi khách chốt","Auto-print confirmed orders")}</button>
            {printable.some(o=>o.printState==="missed") && <p>{tr("Phiếu quá 15 phút chưa được gửi. Chọn đơn cần in bên dưới.","Slips older than 15 minutes were not sent. Select an order below.")}</p>}
            {previous.length>0 && <details><summary className="min-h-12 cursor-pointer">{tr("Kẹt giấy hoặc hỏng phiếu","Paper jam or damaged slip")}</summary>
              <label>{tr("Kiểm tra tại quầy trước khi in lại","Check at the counter before reprinting")}
                <select className={field} value={replacement} onChange={e=>setReplacement(e.target.value)}>
                  <option value="">{tr("Chọn phiếu đã gửi","Select a submitted slip")}</option>
                  {previous.map(o=><option key={o.id} value={o.id}>{o.id} · {money(o.total)}</option>)}
                </select>
              </label>
              <button className={button} disabled={!previous.some(o=>o.id===replacement)} onClick={()=>{
                command("checkHandoff",{order:replacement,kind:"print"});setReplacement("");
              }}>{tr("Đã kiểm tra, cần bản thay thế","Checked, replacement needed")}</button>
            </details>}
            {s?.orders.filter(o=>o.printState==="checked" && !o.hold && !o.paymentReview && ["kitchen","shipping","done"].includes(o.phase)).map(o=>
              <details key={o.id}><summary className="min-h-12 cursor-pointer">{tr("In lại ","Reprint ")}{o.id} · {money(o.total)}</summary>
                <p>{tr("Chỉ in nếu đã kiểm tra tại quầy. Bản mới được đánh dấu để bếp không làm thêm.","Check at the counter first. The new slip will be marked as a reprint.")}</p>
                <button className={button} onClick={()=>command("posPrint",{order:o.id,copy:true})}>{tr("Đã kiểm tra, in lại ","Checked, reprint ")}{o.id}</button>
              </details>)}
            {printable.length>0 && <>{selection(printable)}<button className={button} disabled={!order || !printable.some(o=>o.id===order)} onClick={()=>command("posPrint",{order})}>{tr("In phiếu","Print slip")}</button></>}
            <button className={button} onClick={()=>command("posStop")}>{tr("Ngắt máy in và bỏ các phiếu chờ","Disconnect printer and discard queued slips")}</button></>:
            web?<p>{tr("Mở Máy in trong ứng dụng máy tính để ghép lần đầu.","Open Printer on the desktop app to pair it first.")}</p>:
            devices.length?<><label>{tr("Máy in tại quầy","Counter printer")}<select className={field} value={device} onChange={e=>setDevice(e.target.value)}>
              <option value="">{tr("Chọn máy in","Choose a printer")}</option>{devices.map(d=><option key={d}>{d}</option>)}</select></label>
              <label>{tr("Khổ giấy trên máy tính","System paper width")}<select className={field} value={width} onChange={e=>setWidth(Number(e.target.value))}>
                <option value={80}>80 mm</option><option value={58}>58 mm</option></select></label>
              <button className={button} disabled={!device} onClick={()=>void run(async()=>{
                const r=await api<{cancelled?:boolean;submitted:boolean}>("printTest",{device,width,language:tr("vi","en")});
                if(!r.cancelled)setNotice(r.submitted?tr("Đã gửi. Kiểm tra phiếu tại quầy.","Submitted. Check the slip at the counter."):tr("Chưa rõ kết quả. Kiểm tra máy in.","Unconfirmed. Check the printer."));
              })}>{tr("In thử","Print test")}</button>
              {canRemember && <label className="flex min-h-12 items-center gap-2"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)} className="size-5 shrink-0"/>{tr("Ghi nhớ và tự kết nối khi mở ứng dụng","Remember and reconnect on app launch")}</label>}
              <button className={button} disabled={!s?.automatic || !device} onClick={()=>command("pairPrinter",{device,width,remember:canRemember && remember,language:tr("vi","en")})}>{canRemember && remember?tr("Ghép và tự in đơn mới","Pair and auto-print new orders"):tr("Ghép và tự in trong 12 giờ","Pair and auto-print for 12 hours")}</button></>:
              <p>{tr("Chưa tìm thấy máy in. Cài máy in trên máy tính rồi làm mới.","Install a printer in system settings, then refresh.")}</p>}
          {printer?.uncertain.map(id=><div key={id}>{id} · {tr("Kiểm tra bản cũ hoặc phiếu bị gián đoạn trước khi chốt ca.","Check the earlier or interrupted slip before closing the shift.")}
            <button className={button} onClick={()=>command("checkHandoff",{kind:"print",order:id})}>{tr("Tôi đã kiểm tra","I checked")}</button></div>)}
          {s?.automatic && <details><summary className="min-h-12 cursor-pointer">{tr("Ra lệnh in từ Zalo","Print by Zalo message")}</summary>
            {s.cashier?.paired?<><p>{tr("Nhắn “In DH001” cho bot bằng nick đã ghép. Thay DH001 bằng mã đơn.","Send “Print DH001” to the bot from your paired account. Use your order number.")}</p>
              <button className={button} onClick={()=>command("cashierForget")}>{tr("Gỡ quyền in từ Zalo","Remove Zalo printing access")}</button></>:
              s.cashier?.challenge?<><label>{tr("Mã 6 số nhận từ bot","Six-digit code from the bot")}<input className={field} inputMode="numeric" maxLength={6} value={pin} onChange={e=>setPin(e.target.value)}/></label>
                <button className={button} disabled={!/^\d{6}$/.test(pin)} onClick={()=>command("cashierPair",{candidate:pin})}>{tr("Xác nhận","Confirm")}</button></>:
              code?<p>{tr("Nhắn riêng dòng này cho bot trong 5 phút. Không chia sẻ mã.","Send this privately to the bot within five minutes. Keep it secret.")} <code className="select-all">{code}</code>
                <button type="button" className={button} aria-label={tr("Sao chép lệnh ghép","Copy pairing command")} onClick={async()=>{
                  try{await navigator.clipboard.writeText(code);setNotice(tr("Đã sao chép. Dán vào tin nhắn riêng với bot.","Copied. Paste in a private message to the bot."));}
                  catch{setNotice(tr("Chọn dòng lệnh để sao chép.","Select the command to copy it."));}
                }}><Copy size={18}/></button></p>:
              <button className={button} onClick={()=>command("cashierInvite")}>{tr("Ghép tài khoản của tôi","Pair my account")}</button>}
          </details>}
        </>:null}
        {panel==="pos" && <>
          <p>{tr("Chuyển đơn sang phần mềm bán hàng. Không thu tiền, không điều khiển máy quẹt thẻ.","Send an order to a sales app. No payment collection or card terminal control.")}</p>
          <label>{tr("Nơi nhận","Destination")}<select className={field} value={provider} onChange={e=>{
            setProvider(e.target.value as Provider);setCatalog(undefined);setBranch(0);clear();
          }}><option value="kiotviet">KiotViet Retail</option><option value="sapo">Sapo Web</option></select></label>
          {!link?<button className={button} onClick={()=>setPanel(provider)}>{t("connectors.action.connect")} {title(provider)}</button>:<>
            <p>{title(provider)} · {link.store}</p>
            {!catalog?<button className={button} onClick={()=>void run(openCatalog)}>{tr("Tải chi nhánh và bảng giá","Load branches and prices")}</button>:<>
              {provider==="kiotviet"?<label>{tr("Chi nhánh nhận đơn","Receiving branch")}<select className={field} value={branch} onChange={e=>{setBranch(Number(e.target.value));setProof(undefined);}}>
                <option value={0}>{tr("Chọn chi nhánh","Choose a branch")}</option>{catalog.branches.map(a=><option key={a.id} value={a.id}>{a.name} #{a.id}</option>)}</select></label>:<p>{tr("Chuyển vào gian hàng Sapo Web. Kiểm tra kho xử lý trên Sapo.","Orders go to the Sapo Web store. Check the fulfillment location in Sapo.")}</p>}
              {eligible.length?<>{selection(eligible)}
                <button className={button} disabled={(provider==="kiotviet" && !branch) || !eligible.some(o=>o.id===order)} onClick={()=>void run(async()=>setProof(await api<Proof>("preview",destination)))}>{tr("Xem trước đơn","Preview order")}</button></>:
                <p>{tr("Chỉ chuyển đơn tự lấy mới chốt, chưa thu tiền.","Only newly confirmed, unpaid pickup orders are eligible.")}</p>}
              {proof?.lines && <div className="grid gap-2">
                <strong>{order} · {proof.branch} · {money(proof.total!)}</strong>
                {proof.lines.map(l=><p key={l.productCode}>{l.productName} · {l.productCode} · {l.quantity} × {money(l.price)}</p>)}
                <p>{tr("Có thể làm thay đổi kho bên nhận. Không gửi thông tin khách.","May change stock at the destination. Customer details are excluded.")}</p>
                <button className={button} onClick={()=>void run(async()=>{
                  const r=await api<{result:string;remote?:string}>("transfer",{...destination,token:proof.token,consent:true});
                  await refresh();setNotice(r.result==="submitted"?tr("Đã chuyển đơn #","Order sent #")+r.remote:tr("Kiểm tra bên nhận. Không gửi lại.","Check the destination. Do not resend."));
                })}>{tr("Đồng ý chuyển đơn","Approve transfer")}</button></div>}
            </>}
          </>}
          {s?.orders.filter(o=>o.transfer).map(o=>{
            const l=o.transfer!,d=l.destination;
            return <div key={o.id}>{o.id} · {title(l.provider)} · {d?.store}{l.provider==="kiotviet" && d?" / "+d.name+" #"+d.branch:""}
              {l.remote && <strong> · #{l.remote}</strong>}
              {l.state==="checked"?tr(" · Đã đối chiếu"," · Checked"):l.state==="submitted"?tr(" · Đã chuyển"," · Submitted"):
                <><p>{l.state==="changed"?tr("Đơn đã đổi. Sửa bản bên nhận trước khi tiếp tục.","Order changed. Update the destination first."):
                  tr("Kiểm tra bên nhận. Chờ 2 phút nếu đang gửi.","Check the destination. Wait two minutes if sending.")}</p>
                  <button className={button} onClick={()=>command("checkHandoff",{order:o.id,kind:"transfer"})}>{tr("Tôi đã kiểm tra","I checked")}</button></>}</div>;
          })}
        </>}
        {(panel==="kiotviet" || panel==="sapo") && (!link?
          <form className="grid min-w-0 gap-3" onSubmit={connect} autoComplete="off">
            <p>{tr("Dùng khóa của cửa hàng. Chỉ cần quyền đọc danh mục và chi nhánh. Cấp thêm quyền tạo đơn nếu dùng POS.",
              "Use your store credentials. Allow catalog and branch access. Add order creation only if using POS.")}</p>
            <label>{provider==="kiotviet"?tr("Tên gian hàng KiotViet","KiotViet retailer"):tr("Tên trước .mysapo.net","Store name before .mysapo.net")}
              <input className={field} required name="store" spellCheck={false} autoCapitalize="none" maxLength={63}/></label>
            <label>{provider==="kiotviet"?tr("Mã ứng dụng","Client ID"):tr("Khóa API","API key")}<input required className={field} name="key" type="password" autoComplete="new-password" maxLength={256}/></label>
            <label>{provider==="kiotviet"?tr("Mã bí mật của ứng dụng","Client Secret"):tr("Mã bí mật","API secret")}<input required className={field} name="secret" type="password" autoComplete="new-password" maxLength={512}/></label>
            <p>{tr("Đồng ý lưu khóa đã mã hóa để đồng bộ các thiết bị của bạn. Chưa có đơn nào được gửi.",
              "Store encrypted credentials to sync your devices. No orders will be sent on connection.")}</p>
            <button type="submit" className={button}>{tr("Đồng ý kết nối","Agree and connect")}</button>
          </form>:<>
            <strong>{title(provider)} · {link.store}</strong>
            <button className={button} onClick={()=>void run(openCatalog)}>{tr("Xem bảng giá","View catalog")}</button>
            {catalog && <details open><summary>{catalog.products.length} {tr("mặt hàng","items")}</summary>
              {catalog.products.slice(0,50).map(p=><p key={p.code}>{p.name} · {p.code} · {money(p.price)}</p>)}
              {catalog.products.length>50 && <p>{tr("Hiện 50 mặt hàng đầu.","Showing the first 50 items.")}</p>}</details>}
            {s && <><label>{tr("Cập nhật giá cho","Update prices for")}<select className={field} value={s.thread} onChange={e=>{const id=e.target.value;void run(()=>refresh(id));}}>
              {data.sources.map((a,i)=><option key={a.thread} value={a.thread}>Zalo · {a.name}{data.sources.length>1?" · #"+(i+1):""}</option>)}</select></label>
              <button className={button} disabled={!s.automatic} onClick={()=>void run(async()=>setProof(await api<Proof>("prices",destination)))}>{tr("So sánh giá","Compare prices")}</button></>}
            {proof?.changes && (proof.changes.length?<>{proof.changes.map(c=><p key={c.name}>{c.name} · {money(c.price)} → {money(c.value)}</p>)}
              <button className={button} onClick={()=>void run(async()=>{
                await api("applyPrices",{...destination,token:proof.token,consent:true});await refresh();setNotice(tr("Đã cập nhật giá, giữ nguyên tồn kho.","Prices updated. Stock unchanged."));
              })}>{tr("Cập nhật giá đã xem","Apply reviewed prices")}</button></>:<p>{tr("Không có giá mới khớp tên và đơn vị.","No price changes match by name and unit.")}</p>)}
            <button className={button} onClick={()=>{setPanel("pos");setProof(undefined);}}>{tr("Chuyển sang POS","Open POS")}</button>
            <button className={button} onClick={()=>void run(async()=>{
              await api("disconnect",{provider,link:link.id,consent:true});await refresh();setNotice(tr("Đã xóa khóa đã lưu.","Saved credentials removed."));
            })}>{tr("Ngắt kết nối và xóa khóa","Disconnect and remove credentials")}</button>
          </>)}
      </fieldset>}
    </div>
  </div>,document.body);
}
