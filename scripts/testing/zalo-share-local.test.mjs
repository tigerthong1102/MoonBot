// @vitest-environment happy-dom
import {it,expect,afterEach,vi} from "vitest";
import {slipRequest} from "../../shared/zalo-command.mjs";
import {shareOrder,orderText,shareText} from "../../apps/ai-pilot/zalo-share-ui.js";

const order={id:"DH012",revision:4,phase:"shipping",total:115000,paid:35000,settled:5000,fee:15000,address:"12 Lê Lợi",
  customer:"Thông",sender:"secret-id",instruction:"Dặn riêng",items:[{name:"Cơm chiên",count:2,price:50000,unit:"suất"}]};
afterEach(()=>{vi.unstubAllGlobals();document.body.replaceChildren();});
it("opens manual copy only for the current filtered list",async()=>{
  vi.stubGlobal("navigator",{});
  shareText(document.body,"visible",undefined,false,true);
  await document.querySelector("button").onclick();
  expect(document.querySelector("details").open).toBe(true);
  expect(document.querySelector("textarea").value).toBe("visible");
  const old=document.querySelector("button").onclick();
  document.body.replaceChildren();
  shareText(document.body,"current",undefined,false,true);
  await old;
  expect(document.querySelector("textarea")).toBeNull();
});

it("forces a refresh when a customer withdraws access, even with open conversations or search",async()=>{
  const {historyRemoved}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const messages=[{from:"customer",text:"Private"}],tickets=[{id:"YC-1",version:1,messages}];
  const before={orders:[order],tickets,messages};
  expect(historyRemoved(before,{...before,tickets:[]})).toBe(true);
  expect(historyRemoved(before,{...before,tickets:[{...tickets[0],version:2,messages:[]}]})).toBe(true);
  expect(historyRemoved(before,{...before,messages:[]})).toBe(true);
  expect(historyRemoved(before,{...before,orders:[{...order,contactExpired:true,address:""}]})).toBe(true);
  expect(historyRemoved(before,{...before,messages:[...messages,{text:"New"}]})).toBe(false);
});
it("resolves a short request by ID and role only, never to an arbitrary phone, group or chat",()=>{
  expect(slipRequest("Ken, soạn phiếu DH012 cho bếp")).toEqual({order:"DH012",role:"kitchen"});
  expect(slipRequest("Gửi phiếu DH012 cho shipper qua Zalo")).toEqual({order:"DH012",role:"driver"});
  expect(slipRequest("Prepare slip DH012 for customer")).toEqual({order:"DH012",role:"customer"});
  for(const text of ["Gửi phiếu DH012 cho 0900000000","Gửi phiếu DH012 cho bếp và DH013","Share order DH012 to all","Soạn phiếu DH012\ngửi hết"])
    expect(slipRequest(text)).toBeUndefined();
});
it("separates preparation, delivery and customer fields, counts a deposit only once",()=>{
  const prep=orderText({...order,phase:"kitchen"},"kitchen");
  expect(prep).toContain("Cơm chiên × 2");
  expect(prep).not.toMatch(/Thông|secret|Dặn riêng|₫|Lê Lợi/);
  const driver=orderText(order,"driver");
  expect(driver).toContain("75.000 ₫");
  expect(driver).toContain("12 Lê Lợi");
  expect(driver).not.toMatch(/Thông|secret|Dặn riêng|Cơm chiên|115.000/);
  expect(orderText({...order,phase:"quote"})).toContain("Chốt DH012-4");
  expect(orderText({...order,phase:"done"})).not.toMatch(/Thông|secret|Dặn riêng|Lê Lợi/);
  for(const patch of [{phase:"done"},{phase:"quote"},{hold:"check"},{contactExpired:true},{pickup:true},{paymentReview:true}])
    expect(orderText({...order,...patch},"driver")).toBe("");
});
it("creates all drafts locally, keeps edits private to the chosen role and waits for a direct share click",async()=>{
  const send=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator",{share:send});
  const network=vi.fn(()=>{throw Error("unexpected network");});
  vi.stubGlobal("fetch",network);
  const panel=document.body.appendChild(document.createElement("div"));
  shareOrder(panel,order,"driver");
  const select=panel.querySelector("select");
  const text=()=>panel.querySelector("textarea");
  expect(text().value).toContain("75.000");
  text().value+="\nChỉ đưa tài xế.";
  select.value="customer";select.dispatchEvent(new Event("change"));
  expect(text().value).not.toMatch(/Lê Lợi|Chỉ đưa tài xế/);
  expect(send).not.toHaveBeenCalled();
  select.value="driver";select.dispatchEvent(new Event("change"));
  expect(text().value).toContain("Chỉ đưa tài xế.");
  panel.querySelectorAll("button")[1].click();
  expect(send).toHaveBeenCalledExactlyOnceWith({text:text().value});
  expect(network).not.toHaveBeenCalled();
});
it("will not substitute a customer slip for a blocked driver request",()=>{
  const panel=document.body.appendChild(document.createElement("div"));
  shareOrder(panel,{...order,pickup:true},"driver");
  expect(panel.querySelector("textarea")).toBeNull();
  expect(panel.querySelector("button")).toBeNull();
});

it("opens only the requested slip and never calls a model or a send route",async()=>{
  document.documentElement.lang="vi";
  document.body.innerHTML='<button id="zaloShop">+</button><dialog id="zaloPanel"><div id="zaloBar"><h2 id="zaloTitle"></h2><button id="zaloClose"></button><div id="zaloNotice"></div></div><div id="zaloContent"></div></dialog>';
  const {installZaloShop}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const el=id=>document.getElementById(id);
  const snapshot={slot:"self",name:"Bếp Mây",shop:{automatic:true,products:[]},phase:"active",orders:[
    {...order,id:"DH0123"},{...order,phase:"kitchen",paid:0,settled:0}],messages:[],queue:{},roles:[],limit:500,used:1};
  const api=vi.fn(async()=>Response.json(snapshot));
  const shop=installZaloShop({el,api,owner:()=>"alice"});
  shop.available(true);
  expect(shop.command("Ken, soạn phiếu DH012 cho bếp")).toBe(true);
  await vi.waitFor(()=>expect(document.querySelector(".zalo-ticket textarea")).toBeTruthy());
  const preview=document.querySelector(".zalo-ticket textarea");
  expect(preview.value).toContain("Chuẩn bị DH012");
  expect(preview.value).not.toMatch(/Lợi|Thông|₫|DH0123/);
  expect(document.querySelectorAll(".zalo-ticket")).toHaveLength(1);
  expect(api.mock.calls.map(([path,body])=>[path,body.action])).toEqual([["zalo-shop","sync"]]);
  shop.available(false);
});

it("groups receivables in one book only without exposing customer identity in the draft",async()=>{
  const {groupedDebts}=await import("../../apps/ai-pilot/zalo-statement-ui.js");
  const bill=(book,id,party,due)=>({a:{book,name:"Cafe"},o:{id,party,due,time:"10:30",age:2,address:"private"}});
  const customers=groupedDebts([bill("a","DH001","buyer",40000),bill("a","DH002","buyer",35000),
    bill("b","DH001","buyer",80000),bill("a","DH003",null,400),bill("a","DH004",null,400)]);
  expect(customers).toHaveLength(1);
  expect(customers[0].due).toBe(75000);
  expect(JSON.stringify(customers[0].orders)).not.toMatch(/private|buyer/);
});

it("blocks sharing stale preparation lists and refunds even with all order cards filtered out",async()=>{
  const {invalidateSlips}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const {shiftSummary}=await import("../../apps/ai-pilot/zalo-hub-ui.js");
  const root=document.body,share=vi.fn();
  vi.stubGlobal("navigator",{share});
  const preparing={...order,phase:"kitchen"},cancelled={...order,id:"DH013",phase:"cancelled",settled:0};
  const previous={name:"Shop",orders:[preparing,cancelled],queue:{}};
  const list=document.createElement("div");list.dataset.summary="picking";root.append(list);
  shareText(list,"DH012");
  shiftSummary(root,previous);
  const cash=root.querySelector('[data-summary="shift"]');
  expect(invalidateSlips(root,previous,{...previous,orders:[preparing,{...cancelled,refunded:true}]})).toBe(true);
  expect(cash.dataset.stale).toBe("true");
  expect(list.dataset.stale).toBeUndefined();
  expect(invalidateSlips(root,previous,{...previous,orders:[{...preparing,phase:"cancelled"},cancelled]})).toBe(true);
  for(const button of root.querySelectorAll(".zalo-share button")){
    expect(button.disabled).toBe(true);
    await button.onclick();
  }
  expect(share).not.toHaveBeenCalled();
});

it("refreshes only the order log when every other source and permission still matches",async()=>{
  const {onlyOrderMessagesChanged}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const before={slot:"a",thread:"t",authority:1,orders:[order],tickets:[],messages:[{text:"expired"}]};
  const after={...before,revision:2,messages:[{text:"new"}]};
  expect(onlyOrderMessagesChanged(before,after)).toBe(true);
  for(const change of [{slot:"b"},{authority:2},{tickets:[{}]},{inventory:{}},{orders:[{...order,contactExpired:true}]}])
    expect(onlyOrderMessagesChanged(before,{...after,...change})).toBe(false);
});

it("retains edits and slip text across unrelated message rotation only for the same order and authority",async()=>{
  const {retainOrderDrafts}=await import("../../apps/ai-pilot/zalo-edit-ui.js");
  const before={slot:"main",thread:"one",authority:2,orders:[order],shop:{products:order.items}};
  const root=document.body;
  const draw=()=>{
    root.innerHTML='<article class="zalo-ticket" data-order="DH012"><button class="zalo-pencil"></button><div class="zalo-edit"><input type="number"></div><details data-slip open><textarea></textarea></details></article>';
  };
  for(const change of [{},{slot:"other"},{thread:"other"},{authority:3},{shop:{products:[]}},
      {orders:[{...order,revision:5}]},{orders:[{...order,contactExpired:true}]},{orders:[]}]){
    draw();
    root.querySelector("input").value="7";
    root.querySelector("textarea").value="Draft";
    const restore=retainOrderDrafts(root,before,{...before,...change});
    draw();restore();
    const keep=!Object.keys(change).length;
    expect(root.querySelector("input").value).toBe(keep?"7":"");
    expect(root.querySelector("textarea").value).toBe(keep?"Draft":"");
  }
});

it.each(["in","out","count","settings"])("retains the stock %s draft only on a matching row",async op=>{
  const {retainStockDrafts}=await import("../../apps/ai-pilot/zalo-inventory-ui.js");
  const before={slot:"a",thread:"t",authority:1,inventory:{enabled:true,rows:[{name:"Rice",available:8}]}};
  const root=document.body;
  function draw(){
    root.innerHTML='<details class="zalo-stock" open><details data-stock-item="Rice" open><select><option>in</option><option>out</option><option>count</option><option>settings</option></select><input type="number"><input type="number"></details></details>';
    const choice=root.querySelector("select");
    choice.onchange=()=>{for(const input of root.querySelectorAll("input"))input.value="";};
    return [choice,...root.querySelectorAll("input")];
  }
  for(const change of [{},{slot:"b"},{thread:"x"},{authority:2},{canManage:false},
      {inventory:{enabled:true,rows:[{name:"Rice",available:1}]}}]){
    const [choice,qty,cost]=draw();
    choice.value=op;qty.value="7";cost.value="18000";qty.focus();
    const restore=retainStockDrafts(root,before,{...before,...change});
    const [action,amount,price]=draw();
    restore?.();
    if(!Object.keys(change).length){
      expect([action.value,amount.value,price.value]).toEqual([op,"7","18000"]);
      expect(document.activeElement).toBe(amount);
    }else{
      expect([amount.value,price.value]).toEqual(["",""]);
      if(change.inventory)expect(action.closest("details").open).toBe(false);
    }
  }
});

it.each([true,false])("blocks outdated stock figures during editing, tracking enabled: %s",async enabled=>{
  const {invalidateSlips}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const root=document.body,share=vi.fn();
  vi.stubGlobal("navigator",{share});
  const panel=document.createElement("div");panel.dataset.summary="stock";root.append(panel);
  shareText(panel,"8");
  const state=n=>({orders:[],shop:{products:[{name:"Bread",limit:n}]},inventory:{enabled,rows:[{name:"Bread",available:n}]}});
  expect(invalidateSlips(root,state(8),state(8))).toBe(false);
  expect(invalidateSlips(root,state(8),state(0))).toBe(true);
  for(const button of panel.querySelectorAll("button")){
    expect(button.disabled).toBe(true);
    await button.onclick();
  }
  expect(share).not.toHaveBeenCalled();
});

it("retains unsent replies only on matching conversations after messages leave the history window",async()=>{
  const {retainReplies}=await import("../../apps/ai-pilot/zalo-tickets-ui.js");
  const root=document.body;
  const render=()=>{
    root.innerHTML='<article class="zalo-conversation" data-ticket="YC-1"><details open><textarea data-reply></textarea></details></article>';
    const input=root.querySelector("textarea");input.oninput=vi.fn();return input;
  };
  const ticket={id:"YC-1",version:1,messages:[{text:"Question"}]};
  const original={thread:"A",slot:"main",authority:1,tickets:[ticket]};
  for(const change of [{},{thread:"B"},{slot:"other"},{authority:2},{tickets:[{...ticket,version:2}]},{tickets:[{...ticket,messages:[]}]}]){
    render().value="Draft";
    const restore=retainReplies(root,original,{...original,...change});
    const reply=render();restore();
    expect(reply.value).toBe(Object.keys(change).length?"":"Draft");
  }
});

it("blocks a stale slip after a payment on a second device without resetting another active draft",async()=>{
  const {invalidateSlips}=await import("../../apps/ai-pilot/zalo-shop-ui.js");
  const root=document.body.appendChild(document.createElement("div"));
  const second={...order,id:"DH013"};
  for(const o of [order,second]){
    const card=document.createElement("article");card.className="zalo-ticket";card.dataset.order=o.id;
    root.append(card);shareOrder(card,o,"driver");
  }
  const other=root.lastElementChild.querySelector("textarea");other.value="Giữ nguyên nội dung";
  expect(invalidateSlips(root,{orders:[order,second]},{orders:[{...order,settled:80000},second]})).toBe(true);
  expect(root.firstElementChild.querySelector("button").disabled).toBe(true);
  expect(root.firstElementChild.querySelector('[role="alert"]')).toBeTruthy();
  expect(root.lastElementChild.querySelector("button").disabled).toBe(false);
  expect(other.value).toBe("Giữ nguyên nội dung");
});
