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
  expect(actions[1]).toMatchObject({action:"posReceipt",job:"job",result:"unknown",proof:record.proof});
  expect(actions[2]).toMatchObject({action:"posStop",proof:record.proof,consent:true});
  expect(actions.slice(2).every(a=>a.action==="posStop")).toBe(true);
  const attempts=actions.length;
  const restarted=businessCounter(opts);
  await restarted.resume();
  expect(actions).toHaveLength(attempts);
  offline=false;
  await vi.advanceTimersByTimeAsync(120000);
  expect(print).toHaveBeenCalledTimes(1);
  expect(actions.slice(2).every(a=>a.action==="posStop")).toBe(true);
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
