import {expect,it,vi,beforeEach,afterEach} from "vitest";
import * as X from "xlsx";
import {layoutFields,present,blankLayout,example} from "../../apps/ai-pilot/zalo-layout.js";
import {exportLedger} from "../../apps/ai-pilot/zalo-books.js";
import {exportXml} from "../../apps/ai-pilot/zalo-xml.js";
import {orderReceipt} from "../../apps/ai-pilot/zalo-files-ui.js";
import {columns,slipItems} from "../../apps/ai-pilot/zalo-voucher.js";
import {shopFixture} from "./zalo-shop-fixture.mjs";
let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{try{await fixture?.f.close();}finally{fixture=undefined;vi.unstubAllEnvs();}});
const logo=Buffer.alloc(160*64*4,255).toString("base64");
const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const layout={logo,title:"Bếp Mây & Con",body:example(true),note:"Cảm ơn {{ben_mua}}",align:"right",color:"#0e3344"};
it("keeps the design scoped per merchant, type and chat thread with stale updates rejected",async()=>{
  fixture=await shopFixture({},true);
  const {command,call}=fixture;
    const c=await command("begin",{slot:"main"});
    const {termsVersion}=await import("../../apps/ai-pilot/zalo-authorization.js");
    const active=await command("activate",{slot:"main",id:c.id,accountId:c.accountId,automation:true,consent:true,termsVersion});
  const scope={kind:"sale",slot:"main",thread:active.thread};
  const read=async(kind="sale")=>(await call({action:"readLayout",...scope,kind})).json();
  expect((await read()).layout).toEqual(blankLayout());
  const body={action:"saveLayout",...scope,revision:0,layout,consent:true};
  expect((await call({...body,consent:false})).status).toBe(409);
  expect((await call({...body,thread:"different"})).status).toBe(409);
  expect((await call({...body,slot:"west"})).status).toBe(409);
  expect((await call({...body,layout:{logo:"https://example.invalid"}})).status).toBe(400);
  expect((await call(body)).status).toBe(200);
  expect((await call(body)).status).toBe(409);
  expect((await read()).layout).toEqual(layout);
  expect((await read("delivery")).layout).toEqual(blankLayout());
  expect((await command("readLayout",{kind:"report"})).layout).toEqual(blankLayout());
  expect(JSON.stringify(await command("sync",{slot:"main"}))).not.toContain(logo);
  expect((await call({...body,revision:1,layout:blankLayout()})).status).toBe(200);
  expect(await read()).toEqual({layout:blankLayout(),revision:2});
  expect((await call(body)).status).toBe(409);
},60000);
it("rejects active markup as an image and never evaluates formulas, expressions or remote references",()=>{
  for(const f of [{logo:"<svg/>"},{logo:"https://example.invalid"},{logo:"x"},{color:"url(x)"},{align:"../"},{body:"{{hang_hoa}}\n{{hang_hoa}}"}])expect(()=>layoutFields(f)).toThrow();
  const order={id:"DH007",phase:"done",total:90000,paid:30000,fee:0,items:[{name:"Cơm",price:45000,count:2}]};
  const data=orderReceipt({slot:"main",name:"Bếp"},order,{buyer:{name:"An"}});
  const apply=x=>present(data,x,png,r=>[columns,...slipItems(r)]);
  expect(()=>apply({...layout,body:"{{constructor}}" })).toThrow();
  const out=apply({...layout,title:"=1+2"});
  expect(out.design.rows.flat()).toContain("60.000 ₫");
  const xml=new TextDecoder().decode(exportXml(out));
  expect(xml).toContain("<amount>90000</amount>");
  expect(xml).toContain("Cảm ơn An");
  expect(xml).toContain("<logo ");
  for(const kind of ["xlsx","docx"]){
    const content=exportLedger(X,out,kind);
    expect(X.CFB.read(content,{type:"array"}).FullPaths.some(path=>path.endsWith("/media/logo.png"))).toBe(true);
    if(kind==="xlsx"){
      const sheet=X.read(content,{type:"array"}).Sheets.Phieu;
      expect(sheet.A2.v).toBe("'=1+2");
      expect(sheet.A2.f).toBeUndefined();
    }
  }
  expect(data.design).toBeUndefined();
  expect(order.total).toBe(90000);
});
