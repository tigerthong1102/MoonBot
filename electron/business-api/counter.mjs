import {randomBytes} from "node:crypto";
import {spool} from "./receipt.mjs";

const safe=s=>typeof s==="string" && !!s.trim() && s.length<160 && !/[\p{Cc}\p{Cf}]/u.test(s);
const cloud=new Set(["identity","list","details","catalog","connect","disconnect","transfer","preview","prices","applyPrices",
  "posMode","posPrint","posStop","cashierInvite","cashierPair","cashierForget","checkHandoff"]);
export function businessCounter({api,dialog,BrowserWindow,memory,print=spool}){
  const stations=new Map();
  let busy=false,epoch=0;
  function forget(key,erase=true){
    if(erase)memory?.remove(key);
    clearTimeout(stations.get(key)?.timer);
    stations.delete(key);
  }
  async function close(){
    const stops=Array.from(stations.values(),local=>local.stop());
    epoch++;
    for(const key of stations.keys())forget(key,false);
    memory?.clear();
    if(stops.length)await Promise.race([Promise.allSettled(stops),new Promise(done=>setTimeout(done,1800).unref())]);
  }
  function transport({binding,slot,thread},started){
    return async(action,fields={})=>{
      if(started!==epoch)throw Error("stopped");
      // Old services must refuse the claim itself if they cannot verify a slip.
      const version=["posStart","posClaim","posVerify","posReceipt"].includes(action)?2:1;
      const response=await api({version,binding,slot,thread,action,...fields});
      if([401,403,404].includes(response.status)||(response.status===409 && ["account_changed","shop_changed","shop_missing"].includes(response.data?.error?.code)))throw Error("stopped");
      if(response.status!==200 || !response.data || started!==epoch)throw Error("unavailable");
      return response.data;
    };
  }
  async function resume(){
    const started=epoch;
    try{
      await memory?.restore((key,record)=>{
        if(stations.has(key)||![58,80,210].includes(record.width)||!safe(record.device)||
           ![record.binding,record.slot,record.thread].every(safe)||!/^[a-f0-9]{64}$/.test(record.proof))return;
        listen(key,transport(record,started),record,true);
      },()=>started===epoch);
    }catch{ /* Keep the printer offline if its settings cannot be verified. */ }
  }
  function listen(key,rpc,{proof,device,width,language},remember){
    forget(key,false);
    const local={stop:()=>rpc("posStop",{proof,consent:true}),until:remember?Infinity:Date.now()+43200000,failures:0};
    stations.set(key,local);
    const current=()=>stations.get(key)===local;
    async function stopFailedPrinter(){
      await local.stop();
      if(current())forget(key);
    }
    async function next(){
      if(!current())return;
      if(Date.now()>=local.until){forget(key);return;}
      try{
        if(local.stopping){await stopFailedPrinter();return;}
        const {job}=await rpc("posClaim",{proof});
        if(!current())return;
        local.failures=0;
        if(job){
          let ok=false,denied=false;
          const verify=async()=>{
            denied=true;
            const at=Date.now();
            const {verified}=await rpc("posVerify",{proof,job:job.id});
            denied=!job.id || verified!==job.id || Date.now()-at>=5000;
            return !denied && current();
          };
          try{
            if(print===spool || await verify())ok=await print(BrowserWindow,job,device,width,language,current,verify);
          }catch{ok=false;}
          if(!current())return;
          if(denied){
            await rpc("posReceipt",{proof,job:job.id,result:"unknown"});
          }else if(!ok){
            // Never resume a failed station after a network error or app restart.
            local.stopping=true;
            memory?.remove(key);
            try{await rpc("posReceipt",{proof,job:job.id,result:"unknown"});}
            catch{ /* An unconfirmed claim still requires a counter check. */ }
            if(current())await stopFailedPrinter();
            return;
          }else await rpc("posReceipt",{proof,job:job.id,result:"submitted"});
        }
        if(current())local.timer=setTimeout(next,job?50:7000).unref();
      }catch(error){
        if(!current())return;
        if(error.message==="stopped")forget(key);
        else local.timer=setTimeout(next,Math.min(60000,3000*2**Math.min(5,local.failures++))).unref();
      }
    }
    void next();
  }
  async function request(sender,b){
    const failure={status:409,data:{error:{code:"check_connection"}}};
    if(!b || b.version!==1 || !safe(b.action))return failure;
    const {slot,thread,binding,action,device,width,language}=b;
    const started=epoch,key=JSON.stringify([binding,slot,thread]);
    if(cloud.has(action)){
      try{
        const response=await api(b);
        if(started!==epoch)return failure;
        if(response.status===200 && action==="posStop")forget(key);
        return response;
      }catch{return failure;}
    }
    if(busy||!["devices","printTest","pairPrinter"].includes(action)||!safe(binding))return failure;
    busy=true;
    const current=()=>started===epoch && !sender.isDestroyed();
    const rpc=transport(b,started);
    const tr=(vi,en)=>language==="en"?en:vi;
    try{
      if((await rpc("identity")).binding!==binding)return failure;
      const devices=(await sender.getPrintersAsync()).map(p=>p.name).filter(safe);
      if(action==="devices")return {status:200,data:{devices,canRemember:!!(await memory?.available())}};
      if(![58,80,210].includes(width)||!devices.includes(device)||!current())return failure;
      const test=action==="printTest";
      const remember=!test && b.remember===true;
      if(remember && !await memory?.available())return failure;
      const s=test?null:await rpc("details");
      if(!test && (!s?.automatic || s.thread!==thread || !safe(s.name) || s.printer?.enabled))return failure;
      const prompt=await dialog.showMessageBox({type:"question",cancelId:0,defaultId:0,noLink:true,
        buttons:test?[tr("Hủy","Cancel"),tr("In thử","Test print")]:
          [tr("Hủy","Cancel"),tr("Ghép và tự in","Pair and auto-print"),tr("Chỉ in thủ công","Manual printing only")],
        message:test?tr("In một phiếu thử?","Print one test slip?"):remember?tr("Ghép và ghi nhớ máy in?","Pair and remember this printer?"):tr("Cho phép in từ xa trong 12 giờ?","Allow remote printing for 12 hours?"),
        detail:[device+" · "+(width===210?"A4":width+" mm"),test?tr("Dữ liệu mẫu","Sample data"):s.name,
          remember?tr("Tự kết nối lại khi mở ứng dụng. Ngắt trong mục Máy in hoặc đăng xuất để dừng.","Reconnect on app launch. Disconnect in Printer or sign out to stop."):"",
          test?"":tr("Chọn tự in khi khách chốt đơn hoặc chỉ in khi bạn bấm In phiếu.",
            "Print each new confirmed order automatically or print only on request.")].join("\n")});
      if((prompt.response!==1 && (test || prompt.response!==2)) || !current())return {status:200,data:{cancelled:true}};
      if(test){
        if((await rpc("identity")).binding!==binding)return failure;
        const submitted=await print(BrowserWindow,{order:"DH000",pickup:false,fee:15000,total:105000,paid:40000,test:true,
          items:[{name:tr("Cơm gà mẫu","Sample chicken rice"),count:2,price:45000}]},device,width,language,current);
        return {status:200,data:{submitted}};
      }
      const proof=randomBytes(32).toString("hex");
      try{
        const response=await rpc("posStart",{proof,remember,authority:s.authority,revision:s.revision,automatic:prompt.response===1,consent:true});
        if(!response.printer?.enabled || !current())throw Error("stopped");
        const record={binding,slot,thread,proof,device,width,language};
        if(remember){
          if(!response.printer.remembered)throw Error("unsupported");
          await memory.save(key,record,current);
        }else memory?.remove(key);
        if(!current())throw Error("stopped");
        listen(key,rpc,record,remember);
        return {status:200,data:response};
      }catch{
        // The reply may have been lost after the server committed this pairing.
        try{await rpc("posStop",{proof,consent:true});}catch{ /* Unpolled pairings expire. */ }
        return failure;
      }
    }catch{return failure;}finally{busy=false;}
  }
  return {request,close,resume};
}
