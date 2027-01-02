// @vitest-environment happy-dom
import { afterEach,expect,it,vi } from "vitest";
import html from "../../apps/ai-pilot/mobile.html?raw";
import { mobileCatalog,renderMobilePage } from "../../apps/ai-pilot/mobile-catalog.mjs";
import names from "../../shared/app-language-names.json";
import { zaloSetupCommand,zaloOrdersCommand,zaloFinanceCommand,zaloReportCommand } from "../../shared/zalo-command.mjs";
import { historyRemoved,installZaloShop } from "../../apps/ai-pilot/zalo-shop-ui.js";

afterEach(()=>{document.body.replaceChildren();vi.unstubAllGlobals();});
const el=id=>document.getElementById(id);
for(const language of Object.keys(names))it("Zalo connection, Unicode and direction · "+language,async()=>{
  const catalog=mobileCatalog(language);
  expect(catalog.locale).toBe(language);
  const page=renderMobilePage(html,catalog);
  expect(page.slice(0,512)).toMatch(/<meta charset="utf-8">/);
  expect(page).not.toMatch(/�|Ä‘|á»|Ã¡|Æ¡/);
  if(language==="fa")expect(page).toContain('dir="rtl"');
  document.documentElement.lang=language;
  document.body.innerHTML=page.split("<body>")[1].split('<script type="module"')[0];
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const mock=vi.fn(async()=>Response.json({slot:"self",phase:"off",method:"token"}));
  const shop=installZaloShop({el,api:mock,owner:()=>"alice"});
  shop.available(true);
  el("zaloShop").click();
  await vi.waitFor(()=>expect(panel.querySelector("input[type=password]")).toBeTruthy());
  expect(el("zaloClose").getAttribute("aria-label")).toBe(language==="vi"?"Đóng":"Close");
  expect(el("zaloClose").title).toBe(el("zaloClose").getAttribute("aria-label"));
  expect(el("zaloClose").querySelector("svg[aria-hidden=true]")).toBeTruthy();
  expect(el("zaloClose").textContent).toBe("");
  expect(el("zaloTitle").textContent).toBe(language==="vi"?"StartupBot · Kết nối Zalo":"StartupBot · Connect Zalo");
  expect(panel.textContent).toContain(language==="vi"?"Mã Bot (Token)":"Bot token");
  expect(panel.textContent).not.toMatch(/�|Ä‘|á»|Ã¡|Æ¡/);
  expect(panel.lang).toBe(language==="vi"?"vi":"en");
  expect(mock).toHaveBeenCalledTimes(1);
  shop.available(false);
});
it("English and Vietnamese owner requests open the correct surface without sending or exporting",()=>{
  expect(zaloSetupCommand("Please connect Zalo")).toBe(true);
  expect(zaloOrdersCommand("Show my Zalo orders")).toBe(true);
  expect(zaloReportCommand("Export Zalo orders to Excel")).toBe("xlsx");
  const now=Date.UTC(2026,11,25,23);
  expect(zaloFinanceCommand("Zalo revenue this month",now)).toEqual(zaloFinanceCommand("Doanh thu Zalo tháng này",now));
  expect(zaloFinanceCommand("Export Zalo receivables today as PDF",now)).toEqual({period:"2026-12-26",format:"pdf"});
  expect(zaloFinanceCommand("Send Zalo orders to Sam")).toBeUndefined();
});

it.each(["vi","en"])("keeps the order, editor, shift and report in one language · %s",async language=>{
  vi.resetModules();
  document.documentElement.lang=language;
  const page=renderMobilePage(html,mobileCatalog(language));
  document.body.innerHTML=page.split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop:install}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const product={name:"Rice",unit:"suất",limit:100,price:45000};
  const data={slot:"self",phase:"active",assistant:"ken",name:"Shop 1",shop:{products:[product],automatic:true,fee:15000},
    roles:[],queue:{sent:1},used:1,limit:500,messages:[],
    orders:[{id:"DH001",customer:"Khách 1",phase:"quote",fee:15000,revision:1,total:105000,address:"12 ABC",items:[{...product,count:2}]}]};
  const shop=install({el,owner:()=>"alice",api:async()=>Response.json(data)});
  shop.available(true);el("zaloShop").click();
  await vi.waitFor(()=>expect(panel.querySelector(".zalo-pencil")).toBeTruthy());
  expect(panel.querySelector(".zalo-ticket").textContent.match(/12 ABC/g)).toHaveLength(1);
  for(const icon of ["share","messages","refresh"]){
    const control=panel.querySelector('[data-icon="'+icon+'"]');
    expect(control.textContent).toBe("");
    expect(control.getAttribute("aria-label")).toBeTruthy();
    expect(control.querySelector("svg")).toBeTruthy();
  }
  panel.querySelector(".zalo-pencil").click();
  const all=panel.textContent+" "+[...panel.querySelectorAll("input,textarea")].map(e=>e.placeholder+" "+e.value).join(" ");
  if(language==="en"){
    expect(all).toContain("2 portions × Rice");
    expect(all).toContain("Assigned to · Ken");
    expect(all).toContain("105,000 ₫");
    expect(all).not.toMatch(/[ạ-ỹĐđàáâăêơưô]/iu);
  }else{
    expect(all).toContain("2 suất × Rice");
    expect(all).toContain("Phụ trách · Ken");
    expect(all).toContain("105.000 ₫");
    expect(all).not.toMatch(/Shift|Completed|Payment due|Delivery|Customer|Prices and exports|Share slip|Assigned to|Refresh/);
  }
  shop.available(false);
  const {drawStatement}=await import("../../apps/ai-pilot/zalo-statement-ui.js");
  const root=document.body.appendChild(document.createElement("div"));
  const totals=Object.fromEntries("finished goods fees gross received returned net opening issued recovered advances cod refund unsettled".split(" ").map(k=>[k,0]));
  vi.stubGlobal("Option",function Option(text,value){
    const o=document.createElement("option");o.textContent=text;o.value=value;return o;
  });
  drawStatement(root,{period:"2026-12",label:"Tháng 12/2026",today:"2026-12-26",current:true,accounts:[],sources:[],totals},()=>{},()=>{});
  const report=root.textContent+" "+root.querySelector("textarea").value;
  if(language==="en"){
    expect(report).toContain("December");
    expect(report).not.toMatch(/[ạ-ỹĐđàáâăêơưô]/iu);
  }else{
    expect(report).toMatch(/[Tt]háng 12/u);
    expect(report).not.toMatch(/Closing balance|December|Unpaid|Payment due/);
  }
  const select=vi.fn();
  root.replaceChildren();
  drawStatement(root,{period:"2026-12-26",today:"2026-12-26",accounts:[],sources:[],totals},select,()=>{});
  const field=root.querySelector(".zalo-day input");
  const label=root.querySelector(".zalo-day span");
  expect(label.textContent).toBe(language==="en"?"2026-12-26":"26/12/2026");
  expect(field.max).toBe("2026-12-26");
  field.value="2026-12-24";
  field.dispatchEvent(new Event("input"));
  expect(label.textContent).toBe(language==="en"?"2026-12-24":"24/12/2026");
  field.dispatchEvent(new Event("change"));
  expect(select).toHaveBeenCalledWith("statement",{period:"2026-12-24",book:undefined});
});

it.each(["vi","en"])("shows a distinct reference before each public answer decision in %s",async language=>{
  document.documentElement.lang=language;
  document.body.innerHTML=renderMobilePage(html,mobileCatalog(language)).split("<body>")[1].split('<script type="module"')[0];
  const panel=el("zaloPanel"),content=el("zaloContent");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const asked=Date.UTC(2026,11,26,9),attempted=asked+60000;
  const guide={asked,attempted,question:"Opening hours? <img>",text:"Open 8–18."};
  const held=id=>({orderId:"answers",role:"customer",id:"12345678-1234-4000-8000-"+id,guide});
  const first=held("aaaa11112222"),second=held("bbbb33334444");
  expect(historyRemoved({held:first},{held:{...first,guide:undefined}})).toBe(true);
  expect(historyRemoved({held:first},{held:second})).toBe(true);
  const state={slot:"main",thread:"one",revision:7,authority:2,phase:"active",name:"Shop",canManage:true,
    shop:{products:[],automatic:false,fee:0},used:2,limit:10,tickets:[],ticketOpen:0};
  const api=vi.fn().mockResolvedValueOnce(Response.json({...state,held:first}))
    .mockResolvedValueOnce(Response.json({...state,revision:8,held:second}))
    .mockResolvedValueOnce(Response.json({...state,revision:9,held:first,canManage:false}));
  const shop=installZaloShop({el,api,owner:()=>"seller"});
  shop.available(true);el("zaloShop").click();
  const lookup=text=>[...content.querySelectorAll("button")].find(b=>b.textContent===text);
  const yes=language==="vi"?"Đã kiểm tra, bên nhận có tin":"I verified the message arrived";
  const stop=language==="vi"?"Dừng câu trả lời này":"Stop this reply";
  try{
    await vi.waitFor(()=>expect(content.textContent).toContain("AAAA11112222"));
    expect(content.textContent).toContain(language==="vi"?"Mã tin":"Message reference");
    expect(content.textContent).toContain(guide.question);
    expect(content.textContent).toContain(guide.text);
    for(const at of [asked,attempted])expect(content.textContent).toContain(new Date(at).toLocaleString(language==="vi"?"vi-VN":"en-US"));
    expect(content.querySelector("img")).toBeNull();
    lookup(yes).click();
    await vi.waitFor(()=>expect(content.textContent).toContain("BBBB33334444"));
    expect(content.textContent).not.toContain("AAAA11112222");
    expect(api.mock.calls[1][1]).toMatchObject({action:"resolve",id:first.id,verdict:"received",revision:7});
    lookup(stop).click();
    await vi.waitFor(()=>expect(content.textContent).not.toContain(guide.question));
    expect(api.mock.calls[2][1]).toMatchObject({action:"resolve",id:second.id,verdict:"cancel",revision:8});
    expect(content.textContent).not.toContain("AAAA11112222");
    expect(lookup(yes)).toBeUndefined();
  }finally{shop.available(false);}
});

it.each([
  ["vi","price","Thanh toán"],["en","price","Payment"],
  ["vi","payment","Đã CK DH001"],["en","payment","CK DH001"],
])("keeps inbox alerts localized and sends only a versioned explicit reply · %s · %s",async(language,topic,text)=>{
  vi.resetModules();
  document.documentElement.lang=language;
  const page=renderMobilePage(html,mobileCatalog(language));
  document.body.innerHTML=page.split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop:install}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const t={id:"YC-12345678",state:"open",topic,version:3,updated:Date.now(),delivery:"sent",
    messages:[{from:"customer",text:text+" <img>"}]};
  const row={slot:"self",thread:"test",revision:11,authority:2,phase:"active",name:"bot.12345",canManage:false,
    shop:{products:[],automatic:false,fee:0},used:2,limit:10,tickets:[t],ticketOpen:1,ticketPage:0,ticketPages:2};
  const api=vi.fn(async()=>Response.json(row));
  const shop=install({el,api,owner:()=>"seller"});
  shop.available(true);el("zaloShop").click();
  await vi.waitFor(()=>expect(panel.querySelector(".zalo-check-money")).toBeTruthy());
  expect(el("zaloTitle").textContent).toContain("StartupBot");
  const c=panel.querySelector("[data-ticket]");
  expect(c.querySelector("img")).toBeNull();
  expect(c.textContent).toContain("<img>");
  expect(c.textContent).toContain(language==="en"?"Verify the transaction":"Kiểm tra tiền về");
  expect(c.textContent).not.toMatch(language==="en"?/[ạ-ỹĐđàáâăêơưô]/iu:/Pricing|Customer|Verify|Reply|Send via/);
  const button=c.querySelector('[data-action="reply"]'),input=c.querySelector("textarea");
  expect(button.disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  input.value="  OK  ";input.dispatchEvent(new Event("input"));
  button.click();
  await vi.waitFor(()=>expect(api).toHaveBeenCalledTimes(2));
  expect(api.mock.calls[1][1]).toMatchObject({action:"ticketReply",text:"OK",consent:true,id:t.id,ticketVersion:3,authority:2});
  shop.available(false);
});

it.each(["same","other","updated","limit","held","resolve","shift","orders"])("keeps public answer edits only on the original desk after replying · %s",async change=>{
  vi.resetModules();
  vi.stubGlobal("confirm",()=>true);
  document.documentElement.lang="en";
  document.body.innerHTML=renderMobilePage(html,mobileCatalog("en")).split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop:install}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const t={id:"YC-12345678",state:"open",topic:"other",version:3,updated:Date.now(),messages:[{from:"customer",text:"Hello"}]};
  const second={...t,id:"YC-12345679"};
  const row={slot:"self",thread:"test",revision:11,authority:2,phase:"active",name:"Shop",canManage:true,
    shop:{products:[],automatic:false,fee:0},used:2,limit:10,tickets:[t,second],ticketOpen:2,ticketPage:0,ticketPages:2,
    answers:{text:"Hours = 8am",automatic:false}};
  const sales=["shift","orders"].includes(change);
  if(sales)Object.assign(row,{
    shop:{automatic:true,products:[{name:"Rice",unit:"suất",limit:100,price:45000}],fee:0},
    assistant:"ken",roles:[],queue:{sent:1},messages:[],orders:[{
      id:"DH001",customer:"Test",revision:1,at:t.updated,phase:"kitchen",pickup:true,fee:0,total:45000,
      items:[{name:"Rice",price:45000,count:1,unit:"suất"}]
    }]
  });
  const next={...row,revision:12,tickets:[{...t,version:4},second],authority:change==="other"?3:2,
    answers:change==="updated"?{text:"Hours = 9am",automatic:false}:row.answers};
  let sync;
  const blocked=["limit","held","resolve","shift"].includes(change);
  if(blocked){
    if(change==="limit"){row.used=9;next.used=10;}
    else next.held={id:"12345678-1234-4000-8000-aaaa11112222",orderId:"answers",role:"customer"};
    const timer=globalThis.setTimeout;
    vi.stubGlobal("setTimeout",(fn,ms,...args)=>{
      if(ms===4000){sync=fn;return;}
      return timer(fn,ms,...args);
    });
  }
  const api=vi.fn(async(_,body)=>Response.json(body.changePage?{...next,ticketPage:1,tickets:[]}:body.action==="ticketReply"?next:row));
  const shop=install({el,api,owner:()=>"seller"});
  const editor=()=>panel.querySelector('details[data-shop-form="answers"]');
  const save=()=>[...editor().querySelectorAll("button")].find(b=>b.textContent==="Save for this bot").click();
  const tab=key=>panel.querySelector('[data-section="'+key+'"]');
  try{
    shop.available(true);el("zaloShop").click();
    if(sales){
      await vi.waitFor(()=>expect(panel.querySelector(".zalo-stock")).toBeTruthy());
      tab("messages").click();
    }
    await vi.waitFor(()=>expect(editor()).toBeTruthy());
    const original=editor();
    original.open=true;
    original.querySelector("textarea").value="Hours = 10am";
    original.querySelector("select").value="auto";
    const [input,other]=panel.querySelectorAll("textarea[data-reply]");
    input.closest("details").open=other.closest("details").open=true;
    other.value="Second";other.dispatchEvent(new Event("input"));
    input.value="OK";input.dispatchEvent(new Event("input"));
    save();
    expect(api).toHaveBeenCalledTimes(1);
    if(change==="orders"){
      tab("orders").click();
      const compact=panel.querySelector(".zalo-filter");
      compact.value="all";compact.dispatchEvent(new Event("change"));
      expect(panel.querySelector('.zalo-tabs [aria-pressed=true]').textContent).toMatch(/^All/);
      panel.querySelector('.zalo-tabs [data-filter=work]').click();
      expect(compact.value).toBe("work");
      const tasks=panel.querySelector(".zalo-tasks");
      expect(tasks.querySelector("button").textContent).toBe("Prepare items · 1 order");
      tasks.open=true;
      tasks.querySelector("button").click();
      expect(tasks.open).toBe(false);
      expect(compact.value).toBe("kitchen");
      expect(editor()).toBe(original);
      expect(other.value).toBe("Second");
      expect(api).toHaveBeenCalledTimes(1);
      const updated={...row,revision:12,orders:[{...row.orders[0],phase:"shipping",revision:2}]};
      api.mockResolvedValueOnce(Response.json(updated));
      [...panel.querySelectorAll("button")].find(b=>b.textContent==="Mark as ready").click();
      await vi.waitFor(()=>expect(editor()).not.toBe(original));
      const afterStep=editor();
      expect(afterStep.querySelector("textarea").value).toBe("Hours = 10am");
      expect(panel.querySelectorAll("textarea[data-reply]")[1].value).toBe("Second");
      tab("shift").click();
      api.mockResolvedValueOnce(Response.json({...updated,revision:13}));
      panel.querySelector('[data-icon="refresh"]').click();
      await vi.waitFor(()=>expect(editor()).not.toBe(afterStep));
      tab("messages").click();
      expect(editor().querySelector("textarea").value).toBe("Hours = 10am");
      expect(editor().querySelector("select").value).toBe("auto");
      expect([...panel.querySelectorAll("textarea[data-reply]")].map(box=>box.value)).toEqual(["OK","Second"]);
      expect(api.mock.calls.map(([,body])=>body.action)).toEqual(["sync","step","sync"]);
      return;
    }
    panel.querySelector('[data-action="reply"]').click();
    await vi.waitFor(()=>expect(editor()).not.toBe(original));
    if(blocked){
      const reply=()=>panel.querySelectorAll("textarea[data-reply]")[1];
      const send=()=>panel.querySelectorAll('[data-action="reply"]')[1];
      expect(reply().value).toBe("Second");
      expect(send().disabled).toBe(true);
      send().click();
      expect(api).toHaveBeenCalledTimes(2);
      for(const section of panel.querySelectorAll("details[open]"))section.open=false;
      document.activeElement?.blur();
      api.mockResolvedValueOnce(Response.json({...next,revision:13,held:undefined,used:8}));
      const resolve=change==="resolve" || change==="shift";
      if(change==="shift")tab("shift").click();
      if(resolve){
        [...panel.querySelectorAll("button")].find(b=>b.textContent==="I verified the message arrived").click();
      }else sync();
      await vi.waitFor(()=>expect(send().disabled).toBe(false));
      if(change==="shift")tab("messages").click();
      expect(reply().value).toBe("Second");
      expect(editor().querySelector("textarea").value).toBe("Hours = 10am");
      expect(editor().querySelector("select").value).toBe("auto");
      expect(editor().open).toBe(false);
      expect(panel.querySelector("textarea[data-reply]").value).toBe("");
      expect(api.mock.calls.map(([,b])=>b.action).slice(1)).toEqual(["ticketReply",resolve?"resolve":"sync"]);
      return;
    }
    expect(editor().querySelector("textarea").value).toBe(change==="same"?"Hours = 10am":next.answers.text);
    expect(editor().querySelector("select").value).toBe(change==="same"?"auto":"draft");
    const inputs=panel.querySelectorAll("textarea[data-reply]");
    expect(inputs[0].value).toBe("");
    expect(inputs[1].value).toBe(change==="other"?"":"Second");
    if(change==="same"){
      expect(editor().open).toBe(true);
      const page=()=>[...panel.querySelectorAll("button")].find(b=>b.textContent==="Next").click();
      vi.stubGlobal("confirm",()=>false);
      page();
      expect(api).toHaveBeenCalledTimes(2);
      expect(inputs[1].value).toBe("Second");
      vi.stubGlobal("confirm",()=>true);
      page();
      await vi.waitFor(()=>expect(panel.querySelector("textarea[data-reply]")).toBeNull());
      expect(editor().querySelector("textarea").value).toBe("Hours = 10am");
      expect(editor().querySelector("select").value).toBe("auto");
      editor().querySelector("textarea").value="   ";
      save();
      await vi.waitFor(()=>expect(api.mock.calls.at(-1)[1]).toMatchObject({action:"answers",text:"",automatic:false}));
    }
  }finally{shop.available(false);}
});

it.each(["vi","en"])("names the Zalo plan on the confirmation button and respects a numeric cap · %s",async language=>{
  vi.resetModules();
  document.documentElement.lang=language;
  document.body.innerHTML=renderMobilePage(html,mobileCatalog(language)).split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop:install}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const candidate={slot:"main",phase:"off",method:"token",state:"candidate",accountId:"17",id:"test",allowPlan:true,maxLimit:1000,limit:12};
  const api=vi.fn(async()=>Response.json(candidate));
  const shop=install({el,owner:()=>"owner",api});
  shop.available(true);el("zaloShop").click();
  await vi.waitFor(()=>expect(panel.querySelector("button.primary")).toBeTruthy());
  const submit=panel.querySelector("button.primary");
  const plan=language==="vi"?"theo gói Zalo":"using my Zalo plan";
  expect(submit.textContent).toContain(plan);
  const input=panel.querySelector('input[type="number"]');
  input.value="5";input.dispatchEvent(new Event("input"));
  expect(submit.textContent).not.toContain(plan);
  if(language==="vi"){
    input.value="";input.dispatchEvent(new Event("input"));
    expect(submit.textContent).toContain(plan);
  }
  expect(api).toHaveBeenCalledTimes(1);
  submit.click();
  const sent=api.mock.calls.at(-1)[1];
  expect(sent).toMatchObject({action:"activate",acceptLimit:true,consent:true});
  if(language==="vi"){expect(sent.providerPlan).toBe(true);expect(sent.dailyLimit).toBeUndefined();}
  else{expect(sent.providerPlan).toBeUndefined();expect(sent.dailyLimit).toBe(5);}
  shop.available(false);
});

it.each(["vi","en"])("prepares sales with the connection and uses one save for the first price list · %s",async language=>{
  vi.resetModules();
  document.documentElement.lang=language;
  document.body.innerHTML=renderMobilePage(html,mobileCatalog(language)).split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop:install}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const {termsVersion}=await import("../../apps/ai-pilot/zalo-authorization.js");
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const candidate={slot:"main",phase:"off",method:"token",state:"candidate",id:"test",accountId:"17",canPrepareSales:true,allowPlan:true,maxLimit:1000,limit:12};
  const active={phase:"active",slot:"main",name:"QA",authorization:{version:termsVersion,mode:"ready",at:Date.now()},
    shop:{products:[],fee:0,automatic:false},tickets:[],ticketTotal:0,thread:"tenant",revision:2,authority:1,queue:{},used:0,limit:12,providerPlan:true,orders:[],messages:[],roles:[]};
  const api=vi.fn(async(_,b)=>Response.json(b.action==="sync"?candidate:active));
  const shop=install({el,owner:()=>"owner",api});
  try{
    shop.available(true);el("zaloShop").click();
    await vi.waitFor(()=>expect(panel.querySelector("button.primary")).toBeTruthy());
    panel.querySelector("button.primary").click();
    await vi.waitFor(()=>expect(panel.textContent).toContain(language==="vi"?"Lưu bảng giá":"Save prices"));
    expect(api.mock.calls[1][1]).toMatchObject({action:"activate",automation:true,whenPriced:true,consent:true});
    const editor=panel.querySelector("textarea").closest("details");
    editor.open=true;
    const input=editor.querySelector("textarea");
    expect(input.value).toBe("");
    input.value="Mango, 40000, 5, kg";
    editor.querySelector('input[type="number"]').value="10000";
    editor.querySelector("button.primary").click();
    expect(api.mock.calls[2][1]).toMatchObject({action:"importCatalog",fee:10000,consent:true,thread:"tenant",firstCatalog:true,
      products:[{name:"Mango",price:40000,limit:5,unit:"kg"}]});
  }finally{shop.available(false);}
});

it.each(["vi","en"])("displays a low-stock alert and records one manual intake in %s",async lang=>{
  vi.resetModules();
  document.documentElement.lang=lang;
  document.body.innerHTML=renderMobilePage(html,mobileCatalog(lang)).split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const panel=el("zaloPanel"),calls=[];
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const product={name:"Rice",unit:"kg",limit:5,price:50000};
  const data={thread:"one",revision:8,authority:4,slot:"self",phase:"active",assistant:"ken",name:"Shop",shop:{products:[product],automatic:true,fee:0},
    roles:[],queue:{},used:0,limit:500,messages:[],orders:[],inventory:{enabled:true,entries:[],rows:[
      {...product,onHand:4,held:2,available:2,low:true,minimum:3,sold:1,preparing:2,cost:10000,value:40000}]}};
  const ui=installZaloShop({el,owner:()=>"alice",api:async(_,body)=>{calls.push(body);return Response.json(data);}});
  ui.available(true);el("zaloShop").click();
  await vi.waitFor(()=>expect(panel.querySelector(".zalo-stock")).toBeTruthy());
  panel.querySelector('[data-section="stock"]').click();
  expect(el("zaloContent").dataset.pane).toBe("stock");
  const extra=panel.querySelector(".zalo-add-item");
  expect(extra.querySelector("summary").textContent).toBe(lang==="vi"?"Thêm mặt hàng trong ca":"Add item during shift");
  expect(extra.querySelectorAll("input")).toHaveLength(4);
  const stock=panel.querySelector(".zalo-stock");
  expect(stock.textContent).toContain(lang==="vi"?"Sắp hết":"Low");
  expect(stock.textContent).toContain(lang==="vi"?"40.000 ₫":"40,000 ₫");
  expect(stock.textContent).not.toMatch(lang==="vi"?/Inventory|On hand|Available|Reserved/:/Sắp hết|Tồn thực tế|Đã giữ/);
  stock.open=true;
  const item=stock.querySelector(".zalo-stock-low");
  item.open=true;
  expect(item.hasAttribute("data-sync")).toBe(true);
  const input=item.querySelector("input");
  input.value="1.25";
  input.dispatchEvent(new Event("input"));
  expect(item.hasAttribute("data-sync")).toBe(false);
  expect(item.textContent).toContain(lang==="vi"?"3,25 kg":"3.25 kg");
  item.querySelector("button.primary").click();
  await vi.waitFor(()=>expect(calls.at(-1)).toMatchObject({action:"inventory",operation:"in",name:"Rice",amount:1.25,consent:true,revision:8,authority:4}));
  ui.available(false);
});

it.each(["vi","en"])("reveals OA errors, then collapses the linked form in %s and forgets the previous ID and token",async lang=>{
  document.documentElement.lang=lang;
  document.body.innerHTML=renderMobilePage(html,mobileCatalog(lang)).split("<body>")[1].split('<script type="module"')[0];
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const profile={oaId:"88",name:"Store",checked:1,version:"rev"};
  const api=vi.fn(async(_,b)=>Response.json(b.action==="sync"?{slot:"self",phase:"off",method:"token"}:
    {phase:"oa",profiles:b.action==="oaConnect"?[profile]:[]}));
  const shop=installZaloShop({el,api,owner:()=>"alice"});
  try{
    shop.available(true);
    el("zaloShop").click();
    await vi.waitFor(()=>expect(panel.querySelectorAll(".zalo-methods button")).toHaveLength(2));
    const [bot,oa]=panel.querySelectorAll(".zalo-methods button");
    const field=panel.querySelector('input[type="password"]');
    field.value="88:fixture";
    bot.click();
    expect(panel.querySelector('input[type="password"]')).toBe(field);
    expect(field.value).toBe("88:fixture");
    oa.click();
    expect(field.value).toBe("");
    const form=panel.querySelector("form.zalo-api");
    const [id,token]=form.querySelectorAll("input");
    const status=form.parentElement.querySelector('small[role="status"]');
    const reveal=vi.fn();
    status.scrollIntoView=reveal;
    id.value="88";token.value="88:bot";
    form.onsubmit({preventDefault(){}});
    expect(token.value).toBe("");
    expect(api.mock.calls.some(([,b])=>b.action==="oaConnect")).toBe(false);
    expect(status.textContent).toContain(lang==="vi"?"không dùng mã Bot":"A bot token");
    expect(reveal).toHaveBeenCalledWith({block:"nearest"});
    api.mockResolvedValueOnce(Response.json({}, {status:403}));
    token.value="oa-denied";
    form.onsubmit({preventDefault(){}});
    await vi.waitFor(()=>expect(reveal).toHaveBeenCalledTimes(2));
    expect(status.textContent).toContain(lang==="vi"?"quyền đọc hồ sơ":"profile permissions");
    expect(token.value).toBe("");
    token.value="oa-test";
    form.onsubmit({preventDefault(){}});
    expect(token.value).toBe("");
    await vi.waitFor(()=>expect(form.hidden).toBe(true));
    expect(panel.textContent).toContain("Store · 88");
    expect(id.value).toBe("");
    const more=form.previousElementSibling;
    more.click();
    expect(form.hidden).toBe(false);
    id.value="99";token.value="other";
    more.click();
    expect(form.hidden).toBe(true);
    more.click();
    expect([id.value,token.value]).toEqual(["",""]);
    expect(api.mock.calls.filter(([,b])=>b.action==="oaConnect")).toHaveLength(2);
  }finally{shop.available(false);}
});

it.each(["vi","en"])("asks before using the XLM correction in the owner panel · %s",async language=>{
  document.documentElement.lang=language;
  document.body.innerHTML=renderMobilePage(html,mobileCatalog(language)).split("<body>")[1].split('<script type="module"')[0];
  const panel=el("zaloPanel"),cancelIntent=vi.fn();
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const api=vi.fn(async()=>Response.json({slot:"self",phase:"off",method:"token"}));
  const confirm=vi.fn(()=>false);
  vi.stubGlobal("confirm",confirm);
  const shop=installZaloShop({el,api,owner:()=>"alice",cancelIntent});
  shop.available(true);
  const request=language==="vi"?"Xuất sổ Zalo ra XLM":"Export Zalo orders as XLM";
  expect(shop.command(request)).toBe(true);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining(language==="vi"?"Mình hiểu “XLM” là “XML”":"I read “XLM” as “XML”"));
  expect(api).not.toHaveBeenCalled();
  expect(cancelIntent).toHaveBeenCalledOnce();
  expect(panel.open).toBe(false);
  history.replaceState(null,"","#zalo-books-2025-12-export-xlm");
  shop.available(true);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(api).not.toHaveBeenCalled();
  expect(location.hash).toBe("");
  confirm.mockReturnValue(true);
  expect(shop.command(request)).toBe(true);
  await vi.waitFor(()=>expect(api).toHaveBeenCalledTimes(1));
  expect(panel.open).toBe(true);
  shop.available(false);
});

it("opens the conversation from an alert, fills only that draft and never sends on a suggestion tap",async()=>{
  vi.resetModules();
  document.documentElement.lang="vi";
  const page=renderMobilePage(html,mobileCatalog("vi"));
  document.body.innerHTML=page.split("<body>")[1].split('<script type="module"')[0];
  const {installZaloShop:install}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const panel=el("zaloPanel");
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const t={id:"YC-12345678",state:"open",topic:"support",version:1,updated:123,
    suggestions:["Có chỗ để xe.","Chưa có chỗ để xe."],messages:[{from:"customer",text:"Có chỗ để xe không?"}]};
  const row={slot:"main",thread:"thread1",revision:11,authority:2,phase:"active",name:"Zalo",canManage:false,
    shop:{products:[],automatic:false,fee:0},used:2,limit:10,tickets:[{...t,id:"YC-87654321"},t],ticketOpen:2,ticketPage:1,ticketPages:2};
  const api=vi.fn(async()=>Response.json(row));
  const shop=install({el,api,owner:()=>"seller"});
  shop.available(true);shop.review({thread:row.thread,id:t.id,kind:"question"});
  await vi.waitFor(()=>expect(panel.querySelector("[data-suggestion]")).toBeTruthy());
  expect(api.mock.calls[0][1]).toMatchObject({thread:row.thread,focusTicket:t.id});
  const [target,other]=panel.querySelectorAll("[data-ticket]");
  expect(target.dataset.ticket).toBe(t.id);
  expect(target.querySelector("[data-reply]").closest("details").open).toBe(true);
  target.querySelector("[data-suggestion]").click();
  expect(target.querySelector("[data-reply]").value).toBe(t.suggestions[0]);
  expect(other.querySelector("[data-reply]").value).toBe("");
  expect(api).toHaveBeenCalledTimes(1);
  shop.available(false);
});
