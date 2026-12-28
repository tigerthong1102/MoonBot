import {afterEach,expect,it,vi} from "vitest";
import {prepareReceipt,station} from "../../apps/business-api/print-jobs.mjs";
import {businessCounter} from "../../electron/business-api/counter.mjs";
import {receipt} from "../../electron/business-api/receipt.mjs";
import {stationMemory} from "../../electron/business-api/station-memory.mjs";

const record={binding:"session",slot:"main",thread:"shop-thread",proof:"b".repeat(64),device:"POS1",width:58,language:"vi"};
const key=JSON.stringify([record.binding,record.slot,record.thread]);
const current=()=>true;
const sender={isDestroyed:()=>false,getPrintersAsync:async()=>[{name:"POS1"}]};
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});

async function remembered(rotate=false){
  let map={};
  const file={read:()=>structuredClone(map),write:next=>{map=next;}};
  const tokens=new Map();
  const storage={
    isAsyncEncryptionAvailable:async()=>true,getSelectedStorageBackend:()=>"secure",
    encryptStringAsync:vi.fn(async value=>{
      const token="encrypted-"+tokens.size;
      tokens.set(token,value);
      return Buffer.from(token);
    }),
    decryptStringAsync:async bytes=>({result:tokens.get(bytes.toString()),shouldReEncrypt:rotate})
  };
  const vault=stationMemory(file,storage);
  await vault.save(key,record,current);
  return {file,storage,vault};
}

it("rotates an Electron 43 station envelope without changing the approved destination",async()=>{
  const {file,storage,vault}=await remembered(true);
  const original=file.read();
  const start=vi.fn();
  await vault.restore(start,current);
  expect(start).toHaveBeenCalledExactlyOnceWith(key,record);
  expect(storage.encryptStringAsync).toHaveBeenCalledTimes(2);
  expect(Object.keys(file.read())).toEqual(Object.keys(original));
  expect(file.read()).not.toEqual(original);
  expect(JSON.stringify(file.read())).not.toMatch(/POS1|session|shop-thread/);
});

it("does not revive a station disconnected while its credential is being rotated",async()=>{
  const {file,storage,vault}=await remembered(true);
  storage.encryptStringAsync.mockImplementationOnce(async()=>{vault.remove(key);return Buffer.from("stale");});
  const start=vi.fn();
  await vault.restore(start,current);
  expect(start).not.toHaveBeenCalled();
  expect(file.read()).toEqual({});
});

it.each(["posReceipt","posStop","both"])("stops a failed printer when %s is offline and only retries stopping",async outage=>{
  vi.useFakeTimers();
  const {file,vault}=await remembered();
  const print=vi.fn(async()=>{
    if(outage==="both")throw Error("device timeout");
    return false;
  });
  const actions=[];
  let offline=true;
  const api=async cmd=>{
    actions.push(cmd);
    if(cmd.action==="posVerify")return {status:200,data:{verified:cmd.job}};
    if(cmd.action==="posClaim")return {status:200,data:{job:{id:"job"}}};
    if(offline && (outage===cmd.action||outage==="both")){
      if(cmd.action==="posReceipt")throw Error("network unavailable");
      return {status:503};
    }
    return {status:200,data:{}};
  };
  const opts={api,memory:vault,print};
  const counter=businessCounter(opts);
  await counter.resume();
  await vi.advanceTimersByTimeAsync(60000);
  expect(file.read()).toEqual({});
  expect(actions[1]).toMatchObject({action:"posVerify",job:"job",proof:record.proof});
  expect(actions[2]).toMatchObject({action:"posReceipt",job:"job",result:"unknown",proof:record.proof});
  expect(actions[3]).toMatchObject({action:"posStop",proof:record.proof,consent:true});
  expect(actions.slice(3).every(a=>a.action==="posStop")).toBe(true);
  const attempts=actions.length;
  const restarted=businessCounter(opts);
  await restarted.resume();
  expect(actions).toHaveLength(attempts);
  offline=false;
  await vi.advanceTimersByTimeAsync(120000);
  expect(print).toHaveBeenCalledTimes(1);
  expect(actions.slice(3).every(a=>a.action==="posStop")).toBe(true);
  expect(actions).toHaveLength(attempts+(outage==="posReceipt"?0:1));
  await counter.close();
  await restarted.close();
});

function claim(thread,instruction){
  const order={id:"DH001",phase:"kitchen",pickup:true,items:[{name:"Cơm gà",price:45000,count:2}],fee:0,total:90000,
    instruction,customer:"private-customer",address:"private-address",phone:"private-phone"};
  const data={name:"Bếp & <Mây>",book:{orders:[order]}};
  station(data,{action:"posStart",proof:record.proof,consent:true},10,thread);
  prepareReceipt(data,order,13,12,13);
  return station(data,{action:"posClaim",proof:record.proof},14,thread).job;
}

it("distinguishes identical shops and local order numbers without printing customer contact details",()=>{
  const first=claim("private-thread-a",'Không hành & <tỏi> "sống"');
  const second=claim("private-thread-b");
  expect(first.shop).not.toBe(second.shop);
  expect(second).not.toHaveProperty("instruction");
  const html=receipt(first,58,"vi");
  expect(html).toContain("DH001");
  expect(html).toContain("Bếp &amp; &lt;Mây&gt; · "+first.shop.slice(-10));
  expect(html).toContain("Không hành &amp; &lt;tỏi&gt; &quot;sống&quot;");
  expect(html).not.toContain(second.shop.slice(-10));
  expect(html).not.toMatch(/private-|<tỏi>|<Mây>/);
  expect(receipt(second,80,"en")).not.toContain("Preparation instructions");
  expect(()=>receipt({...first,shop:undefined},58,"vi")).toThrow("invalid_label");
  expect(()=>receipt({...first,instruction:"Chỉ dẫn\u0000"},58,"vi")).toThrow("invalid_label");
});

it.each([["vi",58],["en",80]])("prints a visible test warning and representative amounts in %s on %i mm",async(language,width)=>{
  const print=vi.fn((opts,done)=>done(true));
  let html;
  class Window{
    webContents={...sender,print};
    async loadURL(url){html=decodeURIComponent(url.split(",").slice(1).join(","));}
    isDestroyed(){return false;}
    destroy(){}
  }
  const api=vi.fn(async()=>({status:200,data:{binding:record.binding}}));
  const counter=businessCounter({api,dialog:{showMessageBox:async()=>({response:1})},BrowserWindow:Window});
  const r=await counter.request(sender,{version:1,action:"printTest",binding:record.binding,device:record.device,width,language,
    items:[{name:"private-item"}],instruction:"private-note"});
  expect(r.data.submitted).toBe(true);
  expect(api.mock.calls.every(([cmd])=>cmd.action==="identity")).toBe(true);
  expect(print).toHaveBeenCalledTimes(1);
  expect(html).toContain(language==="vi"?"PHIẾU MẪU · KHÔNG THU TIỀN":"SAMPLE ONLY · DO NOT COLLECT");
  expect(html).toContain(language==="vi"?"Cơm gà mẫu":"Sample chicken rice");
  expect(html).toContain(width===58?"48mm":"70mm");
  expect(html).not.toMatch(/display:\s*none|private-|StartupBot/);
  for(const amount of [45000,90000,15000,105000,40000,65000]){
    const formatted=amount.toLocaleString(language==="vi"?"vi-VN":"en-US");
    expect(html).toContain(formatted+([105000,40000,65000].includes(amount)?" ₫":""));
  }
  await counter.close();
});

it.each(["stop","payment","hold","timeout","repeat"])("checks the current paper exactly once before the spooler (%s)",async change=>{
  vi.useFakeTimers();
  const {vault}=await remembered();
  const item={id:"DH001",phase:"kitchen",pickup:true,fee:0,total:45000,items:[{name:"Cơm gà",count:1,price:45000}]};
  const data={name:"Bếp",book:{orders:[item]}};
  const proof=record.proof;
  station(data,{action:"posStart",proof,remember:true,consent:true},10);
  prepareReceipt(data,item,20,20,20);
  let now=21;
  const print=vi.fn((_args,done)=>done(true));
  class Window{
    webContents={...sender,print};
    async loadURL(){
      if(change==="stop")station(data,{action:"posStop",consent:true},++now);
      if(change==="payment")item.paid=30000;
      if(change==="hold")item.hold="Đổi món";
      if(change==="timeout")now+=120000;
    }
    isDestroyed(){return false;}
    destroy(){}
  }
  const calls=[];
  const api=async cmd=>{
    calls.push(cmd.action);
    const r=station(data,cmd,++now,record.thread);
    if(cmd.action==="posVerify" && change==="repeat"){
      expect(r.verified).toBe(cmd.job);
      expect(station(data,cmd,++now,record.thread).verified).toBe(false);
    }
    return r?{status:200,data:r}:{status:409,data:{error:{code:"shop_changed"}}};
  };
  const counter=businessCounter({api,memory:vault,BrowserWindow:Window});
  try{
    await counter.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.slice(0,2)).toEqual(["posClaim","posVerify"]);
    expect(print).toHaveBeenCalledTimes(change==="repeat"?1:0);
    expect(item.pos.state).toBe(change==="repeat"?"submitted":change==="stop"?"claimed":"unknown");
  }finally{await counter.close();}
});

it.each([true,false])("revokes a lost pairing response, with the counter still reachable: %s",async reachable=>{
  const data={name:"Quầy",book:{orders:[]}};
  const {vault}=await remembered();
  vault.clear();
  const start=Date.now();
  const commands=[];
  const api=async b=>{
    if(b.action==="identity")return {status:200,data:{binding:record.binding}};
    if(b.action==="details")return {status:200,data:{thread:record.thread,automatic:true,name:data.name,authority:1,revision:2}};
    commands.push(b);
    if(b.action==="posStop" && !reachable)throw Error("offline");
    const result=station(data,{...b,verifiedBridge:b.version===2},start);
    if(b.action==="posStart")throw Error("lost");
    return {status:200,data:result};
  };
  const counter=businessCounter({api,memory:vault,dialog:{showMessageBox:async()=>({response:1})}});
  try{
    expect((await counter.request(sender,{...record,action:"pairPrinter",version:1,remember:true})).status).toBe(409);
    expect(commands.map(c=>c.action)).toEqual(["posStart","posStop"]);
    expect(commands[0].version).toBe(2);
    expect(commands[1].proof).toBe(commands[0].proof);
    expect(data.printer.until).toBe(reachable?0:start+120000);
    expect(station(data,{action:"posClaim",proof:commands[0].proof},start+120000)).toBeUndefined();
    expect(station(data,{action:"posStart",proof:record.proof,consent:true},start+120000)).toEqual({changed:true});
  }finally{await counter.close();}
});

it("keeps the station running if only the verification request times out",async()=>{
  vi.useFakeTimers();
  const {vault}=await remembered();
  const print=vi.fn(async()=>true);
  let claimed=0;
  const receipts=[];
  const api=async b=>{
    if(b.action==="posClaim")return {status:200,data:++claimed<=2?{job:{id:"slip"+claimed}}:{}};
    if(b.action==="posVerify"){
      if(b.job==="slip1")throw Error("temporary outage");
      return {status:200,data:{verified:b.job}};
    }
    if(b.action==="posReceipt")receipts.push([b.job,b.result]);
    return {status:200,data:{}};
  };
  const counter=businessCounter({api,memory:vault,print});
  try{
    await counter.resume();
    await vi.advanceTimersByTimeAsync(200);
    expect(receipts).toEqual([["slip1","unknown"],["slip2","submitted"]]);
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0][1].id).toBe("slip2");
  }finally{await counter.close();}
});

it("does not claim a job on a service without the verification protocol",async()=>{
  vi.useFakeTimers();
  const {vault}=await remembered();
  const print=vi.fn(async()=>true);
  const api=vi.fn(async b=>b.version===1?{status:200,data:{job:{id:"old"}}}:{status:409,data:{error:{code:"check_connection"}}});
  const counter=businessCounter({api,memory:vault,print});
  try{
    await counter.resume();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.mock.calls.length).toBeGreaterThan(0);
    expect(api.mock.calls.every(([cmd])=>cmd.action==="posClaim" && cmd.version===2)).toBe(true);
    expect(print).not.toHaveBeenCalled();
  }finally{await counter.close();}
});
