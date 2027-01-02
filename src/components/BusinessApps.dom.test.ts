// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import {shopSearchFromLink} from "@/lib/business-link";
import {intlLocale,setLocale} from "@/lib/i18n";
import {copyText} from "@/lib/copy-text";
import {pickOption} from "@/testing/select";
import {BusinessDialog,useBusinessApps} from "./BusinessApps";

vi.mock("@/lib/copy-text",()=>({copyText:vi.fn()}));
vi.mock("./ZaloShopPanel",()=>({default:({close}:{close:()=>void})=>createElement("button",{onClick:close,"data-zalo-back":""},"Back")}));
const {send}=vi.hoisted(()=>({send:vi.fn()}));
vi.mock("@/lib/relay-server",()=>({relayLink:()=>null,serverFetch:send}));
const store={slot:"main",thread:"t",name:"Bếp Mây",automatic:true,revision:1,authority:2,orders:[]};
function Apps({web,initial}:{web:boolean;initial?:string}){
  return useBusinessApps({web,initial,enabled:true,connected:false,category:null,search:""}).cards;
}
const dialog=()=>document.querySelector<HTMLElement>('[aria-labelledby="counter-title"]');
it("recovers an interrupted account check on refresh and still checks sign-in first",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const state=vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("owner@example.test").mockResolvedValue(null);
  const businessApi=vi.fn(async({action}:{action:string})=>({status:200,data:action==="identity"?{binding:"active"}:{links:[{provider:"sapo"}],sources:[]}}));
  vi.stubGlobal("ogb",{personalAccount:{state,businessApi}});
  function Inventory({refreshKey}:{refreshKey:number}){
    return useBusinessApps({web:false,enabled:true,connected:true,category:null,search:"",refreshKey}).count;
  }
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const refresh=(refreshKey:number)=>act(async()=>root.render(createElement(Inventory,{refreshKey})));
  try {
    await refresh(0);
    expect(businessApi).not.toHaveBeenCalled();
    await refresh(1);
    expect(host.textContent).toBe("1");
    await refresh(2);
    expect(host.textContent).toBe("0");
    expect(businessApi.mock.calls.map(([request])=>request.action)).toEqual(["identity","list"]);
  } finally {await act(async()=>root.unmount());}
});
it("skips an automatic inventory read when signed out or the account changes during a read",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const deferred=Promise.withResolvers<string|null>();
  const state=vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(deferred.promise).mockResolvedValue(null);
  const businessApi=vi.fn();
  let change:(()=>void)|undefined;
  vi.stubGlobal("ogb",{personalAccount:{state,businessApi,onChange:(fn:()=>void)=>{
    change=fn;
    return ()=>{change=undefined;};
  }}});
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(Apps,{web:false})));
    expect(businessApi).not.toHaveBeenCalled();
    await act(async()=>change!());
    expect(state).toHaveBeenCalledTimes(2);
    await act(async()=>change!());
    await act(async()=>deferred.resolve("previous@example.test"));
    expect(businessApi).not.toHaveBeenCalled();
    state.mockResolvedValue("new@example.test");
    businessApi.mockResolvedValueOnce({status:200,data:{binding:"new"}}).mockResolvedValueOnce({status:200,data:{links:[],sources:[]}});
    await act(async()=>change!());
    expect(businessApi.mock.calls.map(([body])=>body.action)).toEqual(["identity","list"]);
    expect(businessApi.mock.calls[1]![0].binding).toBe("new");
  } finally {await act(async()=>root.unmount());}
  expect(change).toBeUndefined();
});
async function panel(web:boolean,lang:string,initial?:string){
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale(lang);
  let active=true;
  let paired=false;
  const invoke=vi.fn(async (b:Record<string,unknown>)=>{
    if(!active)return {status:409,data:{error:{code:"account_changed"}}};
    if(b.action!=="identity")expect(b.binding).toBe("session");
    switch(b.action){
      case "identity":return {status:200,data:{binding:"session"}};
      case "list":return {status:200,data:{links:[],sources:[store]}};
      case "devices":return {status:200,data:{devices:["Quầy 1"],canRemember:true}};
      case "pairPrinter":
        expect(b.device).toBe("Quầy 1");expect(b.remember).toBe(true);
        paired=true;break;
      case "posMode":expect(b.automatic).toBe(false);break;
      case "details":break;
      default:throw Error("unexpected");
    }
    return {status:200,data:{...store,printer:paired?{enabled:true,remembered:true,automatic:b.action!=="posMode",waiting:0,uncertain:[]}:undefined}};
  });
  vi.stubGlobal("ogb",web?undefined:{personalAccount:{state:async()=>"owner@example.test",businessApi:invoke}});
  send.mockImplementation(async (path:string,options:RequestInit)=>{
    expect(path).toBe("/api/connections/business");
    const result=await invoke(JSON.parse(String(options.body)));
    return {status:result.status,json:async()=>result.data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  await act(async()=>root.render(createElement(Apps,{web,initial})));
  const click=async(selector:string)=>act(async()=>document.querySelector<HTMLButtonElement>(selector)!.click());
  return {click,invoke,expire:()=>{active=false;},unmount:()=>act(async()=>root.unmount())};
}
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();setLocale("en");document.body.replaceChildren();});

it("shows who receives the key and counts a catalog link only once",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("vi");
  const scope="owner-b@example.test";
  const data={links:[{provider:"sapo",id:"verified",store:"QA"}],sources:[]};
  send.mockImplementation(async (_path:string,options:RequestInit)=>{
    const {action}=JSON.parse(String(options.body));
    return {status:200,json:async()=>action==="identity"?{account:scope,binding:"opaque-binding"}:data};
  });
  function Connected(){
    const {count,cards}=useBusinessApps({web:true,enabled:true,connected:true,category:null,search:""});
    return createElement("main",null,count,cards);
  }
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(Connected)));
    expect(document.querySelector("main")!.textContent).toMatch(/^1/);
    expect(document.querySelector("[data-native-card=pos]")).toBeNull();
    await act(async()=>document.querySelector<HTMLButtonElement>("[data-native-card=sapo]")!.click());
    expect(dialog()?.querySelector("[data-retail-account]")?.textContent).toContain(scope);
    expect(dialog()?.textContent).not.toContain("opaque-binding");
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"kiotviet",close:vi.fn()})));
    expect(dialog()?.querySelector("[data-retail-account]")?.textContent).toContain(scope);
    expect(dialog()?.querySelector("form")).toBeTruthy();
    expect(send.mock.calls.every(([,options])=>["identity","list"].includes(JSON.parse(String(options.body)).action))).toBe(true);
  }finally{await act(async()=>root.unmount());}
});

it.each(["pos","printer"] as const)("returns to %s with fresh sources after Zalo setup",async initial=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("vi");
  let connected=false;
  send.mockImplementation(async (_path:string,options:RequestInit)=>{
    const {action}=JSON.parse(String(options.body));
    expect(["identity","list","details"]).toContain(action);
    return {status:200,json:async()=>action==="identity"?{binding:"owner"}:
      action==="list"?{links:[],sources:connected?[store]:[]}:store};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial,close:vi.fn()})));
    await act(async()=>[...dialog()!.querySelectorAll("button")].find(el=>el.textContent==="Kết nối Zalo")!.click());
    expect(dialog()).toBeNull();
    connected=true;
    await act(async()=>document.querySelector<HTMLButtonElement>("[data-zalo-back]")!.click());
    expect(dialog()?.textContent).toContain(store.name);
    expect(dialog()?.textContent).not.toContain("Kết nối Zalo");
  }finally{await act(async()=>root.unmount());}
});

it.each(["vi","en"])("offers independent experimental apps on web in %s, without local device access",async lang=>{
  const p=await panel(true,lang);
  try{
    const cards=[...document.querySelectorAll<HTMLButtonElement>("[data-native-card]")];
    expect(cards.map(c=>c.dataset.nativeCard)).toEqual(["printer","pos","kiotviet","sapo"]);
    for(const card of cards){
      expect(card.textContent).toContain(lang==="vi"?"(Thử nghiệm)":"(Beta)");
      await act(async()=>card.click());
      expect(dialog()?.textContent).toContain(card.querySelector(".font-semibold")!.textContent);
      if(["kiotviet","sapo"].includes(card.dataset.nativeCard!))expect(dialog()?.querySelectorAll('input[type=password]')).toHaveLength(2);
      await p.click(lang==="vi"?'[aria-label="Đóng"]':'[aria-label="Close"]');
    }
    expect(p.invoke.mock.calls.some(([b])=>b.action==="devices")).toBe(false);
  }finally{await p.unmount();}
});

it("opens the requested printer from mobile and clears private fields on session change",async()=>{
  const p=await panel(true,"vi","@counter-printer");
  try{
    expect(dialog()?.textContent).toContain(store.name);
    expect(dialog()?.textContent).toContain("ghép lần đầu");
    p.expire();
    await p.click('[aria-label="Làm mới"]');
    expect(dialog()?.textContent).not.toContain(store.name);
    expect(dialog()?.textContent).toContain("đăng nhập lại");
  }finally{await p.unmount();}
});

it("offers auto-print on the chosen desktop with one installed printer and exposes the off switch",async()=>{
  const p=await panel(false,"vi","@counter-printer");
  try{
    const clickText=async(text:string)=>act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent===text)!.click());
    expect(dialog()!.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true);
    await clickText("Ghép máy in");
    await clickText("Tắt tự in đơn mới");
    expect(dialog()?.textContent).toContain("Bật tự in khi khách chốt");
    expect(send).not.toHaveBeenCalled();
  }finally{await p.unmount();}
});

it.each([false,true])("opens the POS printer for the selected Zalo shop without a retail account, web=%s",async web=>{
  const p=await panel(web,"vi","@counter-pos");
  try{
    const choose=async(text:string)=>act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent===text)!.click());
    await choose("Máy in POS");
    expect(dialog()?.textContent).toContain(store.name);
    if(web)expect(dialog()?.textContent).toContain("ghép lần đầu");
    else {
      await choose("Ghép máy in");
      expect(p.invoke.mock.calls.find(([b])=>b.action==="pairPrinter")?.[0]).toMatchObject({thread:store.thread,slot:store.slot});
      expect(dialog()?.textContent).toContain("Tắt tự in đơn mới");
    }
    expect(p.invoke.mock.calls.filter(([b])=>b.action==="devices")).toHaveLength(web?0:1);
    expect(p.invoke.mock.calls.some(([b])=>["transfer","posPrint","catalog"].includes(String(b.action)))).toBe(false);
  }finally{await p.unmount();}
});

it("opens only the requested catalog screen from a mobile link", () => {
  expect(shopSearchFromLink("#counter-zalo")).toBe("Zalo");
  for (const id of ["printer", "pos", "kiotviet", "sapo"]) {
    expect(shopSearchFromLink("#counter-" + id)).toBe("@counter-" + id);
  }
  for (const invalid of ["#counter-print", "#counter-printer?order=DH001", "#counter-pos/checkout", "#counter-sapo&token=x", "#zalo"]) {
    expect(shopSearchFromLink(invalid)).toBeUndefined();
  }
});

it.each([true,false])("uses the saved POS reference alongside the iOS shop label, web = %s",async web=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("en");
  const sources=[
    {...store,thread:"counter-test-001",inboxOnly:true,automatic:false,name:"  BẾP   MÂY  "},
    {...store,slot:"shop2",thread:"counter-test-002"},
    {...store,slot:"shop3",thread:"counter-test-003"},
    {...store,slot:"shop4",thread:"counter-test-004",name:"Bếp Nắng",paymentCode:"FFFF000011"},
    {...store,slot:"shop5",thread:"counter-test-005",name:"57493015"},
  ];
  const order={id:"DH001",phase:"kitchen",total:50000,transfer:{provider:"sapo",state:"unknown",destination:{store:"qa"}}};
  const checked:unknown[]=[];
  let loadedThread:unknown;
  const settleSource=async(expected:string)=>{
    await act(async()=>{await vi.waitFor(()=>expect(loadedThread).toBe(expected));});
  };
  const invoke=async(command:Record<string,unknown>)=>{
    if(command.action==="details")loadedThread=command.thread;
    const source=sources.find(a=>a.thread===command.thread);
    if(command.action==="checkHandoff")checked.push(command);
    const orders=source?.slot==="shop4"?[
      {...order,transfer:{...order.transfer,shopCode:"50454618C3"}},{...order,id:"DH002"},
    ]:[order];
    const data=command.action==="identity"?{binding:"owner"}:command.action==="list"?{sources,links:[]}:{...source,orders};
    return {status:200,data};
  };
  vi.stubGlobal("ogb",web?undefined:{personalAccount:{state:async()=>"owner@example.test",businessApi:invoke}});
  send.mockImplementation(async (_:string,options:RequestInit)=>{
    const result=await invoke(JSON.parse(String(options.body)));
    return {status:result.status,json:async()=>result.data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  const confirm=()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent==="I checked · DH001")!;
  try{
    await act(async()=>root.render(createElement(Apps,{web,initial:shopSearchFromLink("#counter-pos")})));
    await settleSource("counter-test-002");
    expect(confirm()?.parentElement?.textContent).toContain("Bếp Mây · D8464BE576");
    expect(dialog()?.innerHTML).not.toContain("counter-test-");
    expect(dialog()?.textContent).not.toContain("57493015");
    expect(dialog()?.textContent).toContain("BẾP MÂY · B14765C09B");
    expect(dialog()?.textContent).not.toContain("Bếp Nắng · ");
    const label="Bếp Mây · 0328878596";
    const option=[...dialog()!.querySelectorAll("option")].find(o=>o.textContent===label)!;
    sources.reverse();
    await pickOption('button[aria-label="Order source"]',option.value,dialog()!);
    await settleSource("counter-test-003");
    expect(confirm()?.parentElement?.textContent).toContain(label);
    expect(checked).toEqual([]);
    await act(async()=>confirm().click());
    expect(checked).toMatchObject([{order:"DH001",kind:"transfer",thread:"counter-test-003",slot:"shop3",consent:true}]);
    const unique=[...dialog()!.querySelectorAll("option")].find(o=>o.textContent==="Bếp Nắng")!;
    await pickOption('button[aria-label="Order source"]',unique.value,dialog()!);
    await settleSource("counter-test-004");
    expect(confirm()?.parentElement?.textContent).toContain("DH001 50454618C3");
    const legacy=[...dialog()!.querySelectorAll("button")].find(b=>b.textContent==="I checked · DH002")!;
    expect(legacy.parentElement?.querySelector("bdi.select-all")).toBeNull();
    expect(dialog()?.textContent).not.toContain("FFFF000011");
    expect(dialog()?.innerHTML).not.toContain("counter-test-");
  }finally{await act(async()=>root.unmount());}
});

it.each([true,false])("rechecks an early pageshow safely, same account = %s",async same=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("ogb",undefined);
  setLocale("en");
  let resolve!:()=>void;
  const delay=new Promise<void>(done=>{resolve=done;});
  let reads=0;
  send.mockImplementation(async (_:string,options:RequestInit)=>{
    const {action,binding}=JSON.parse(String(options.body));
    if(action==="identity"){
      const first=++reads===1;
      if(first)await delay;
      return {status:200,json:async()=>({binding:first||same?"one":"two"})};
    }
    expect(binding).toBe("one");
    return {status:200,json:async()=>action==="list"?{links:[],sources:[store]}:store};
  });
  const close=vi.fn();
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"printer",close})));
    expect(reads).toBe(1);
    await act(async()=>{window.dispatchEvent(new Event("pageshow"));});
    expect(close).not.toHaveBeenCalled();
    expect(dialog()?.style.visibility).toBe("hidden");
    await act(async()=>{resolve();});
    expect(reads).toBe(2);
    expect(close).toHaveBeenCalledTimes(same?0:1);
    expect(dialog()?.style.visibility).toBe(same?"":"hidden");
  }finally{await act(async()=>root.unmount());}
});


it("keeps a cashier command only for the current invitation and reopens pairing on expiry", async () => {
  vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
  vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let serial=0;
  let cashier:{paired:boolean;challenge:boolean;invitation?:string;until?:number}={paired:false,challenge:false};
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));
    let data;
    if(body.action==="identity")data={binding:"account-A"};
    else {
      expect(body.binding).toBe("account-A");
      if(body.action==="list")data={links:[],sources:[store]};
      else if(body.action==="details")data={...store,cashier};
      else if(body.action==="cashierInvite") {
        const invitation="invite-"+ ++serial;
        cashier={paired:false,challenge:false,invitation,until:Date.now()+300000};
        data={...store,cashier,code:"/ken-in "+invitation};
      } else throw Error(body.action);
    }
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  const click=async(text:string)=>{
    const b=[...dialog()!.querySelectorAll("button")].find(b=>(b.getAttribute("aria-label")??b.textContent)===text);
    expect(b).toBeDefined();
    await act(async()=>b!.click());
  };
  const code=()=>dialog()?.querySelector("code")?.textContent;
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"printer",close:()=>{}})));
    dialog()!.querySelector("details")!.open=true;
    await click("Pair my account");expect(code()).toBe("/ken-in invite-1");
    await click("Refresh");expect(code()).toBe("/ken-in invite-1");
    vi.mocked(copyText).mockResolvedValueOnce("failed").mockResolvedValueOnce("copied");
    await click("Copy pairing command");
    expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe("Select the command to copy it.");
    await click("Copy pairing command");
    expect(copyText).toHaveBeenLastCalledWith("/ken-in invite-1");
    expect(dialog()?.querySelector('[role="status"]')?.textContent).toContain("Copied.");
    cashier={paired:false,challenge:false,invitation:"other-device",until:Date.now()+300000};
    await click("Refresh");expect(code()).toBeUndefined();
    await click("Pair my account");expect(code()).toBe("/ken-in invite-2");
    await act(async()=>{await vi.advanceTimersByTimeAsync(300000);});
    expect(code()).toBeUndefined();
    await click("Pair my account");expect(code()).toBe("/ken-in invite-3");
  }finally{await act(async()=>root.unmount());vi.useRealTimers();}
});

it("uses the app menu for the destination and the selected language for shared labels and prices", async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const source={...store,orders:[{id:"DH001",total:125000,phase:"kitchen",fee:0,pickup:true}]};
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const {action}=JSON.parse(String(init.body));
    const data=action==="identity"?{binding:"owner"}:action==="list"?{links:[{provider:"kiotviet",id:"a",store:"QA"},{provider:"sapo",id:"b",store:"QA"}],sources:[source]}:
      action==="catalog"?{branches:[],products:[]}:source;
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    setLocale("de");
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"pos",close:()=>{}})));
    expect(dialog()?.querySelector('button[aria-label="Aktualisieren"]')).toBeTruthy();
    await pickOption('button[aria-label="Destination"]',"sapo",dialog()!);
    expect(dialog()?.textContent).not.toContain("Load branches and prices");
    await act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent==="Choose an order")!.click());
    expect(dialog()?.textContent).toContain("Orders go to the Sapo Web store");
    const amount=new Intl.NumberFormat(intlLocale(),{style:"currency",currency:"VND"}).format(125000);
    expect(dialog()?.querySelector('option[value="DH001"]')?.textContent).toContain(amount);
    await act(async()=>{setLocale("vi");});
    expect(dialog()?.textContent).toContain("gian hàng Sapo Web");
  }finally{await act(async()=>root.unmount());}
});

it.each(["vi","en","pt-br"])("keeps the provider consent and its submit action together in the scrollable form in %s",async lang=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale(lang);
  const requests:Record<string,unknown>[]=[];
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const b=JSON.parse(String(init.body));requests.push(b);
    const data=b.action==="identity"?{binding:"owner"}:b.action==="list"?{links:[],sources:[]}:{ok:true};
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"kiotviet",close:()=>{}})));
    const form=dialog()!.querySelector("form")!;
    const scroll=form.closest("fieldset")!.parentElement!;
    const submit=form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    expect(scroll.classList.contains("overflow-y-auto")).toBe(true);
    expect(scroll.contains(submit)).toBe(true);
    expect(scroll.contains(dialog()!.querySelector("h2"))).toBe(false);
    const consent={vi:"Đồng ý lưu khóa đã mã hóa",en:"Store encrypted credentials","pt-br":"Salve as credenciais criptografadas"};
    const button={vi:"Đồng ý kết nối",en:"Agree and connect","pt-br":"Concordar e conectar"};
    expect(form.textContent).toContain(consent[lang as keyof typeof consent]);
    expect(form.querySelector("p")!.textContent).toContain("KiotViet");
    expect(submit.textContent).toBe(button[lang as keyof typeof button]);
    for(const name of ["store","key","secret"])
      form.querySelector<HTMLInputElement>('[name="'+name+'"]')!.value="qa-"+name;
    expect(requests.some(b=>b.action==="connect")).toBe(false);
    scroll.scrollTo({top:scroll.scrollHeight});
    await act(async()=>submit.click());
    expect(requests.filter(b=>b.action==="connect")).toEqual([{
      action:"connect",version:1,binding:"owner",provider:"kiotviet",store:"qa-store",key:"qa-key",secret:"qa-secret",consent:true,
    }]);
  }finally{await act(async()=>root.unmount());}
});

it.each(["kiotviet","sapo"])("keeps only the store name after a failed %s connection",async provider=>{
  const p=await panel(true,"vi");
  try{
    await p.click('[data-native-card="'+provider+'"]');
    const form=dialog()!.querySelector("form")!;
    const input=(name:string)=>form.querySelector<HTMLInputElement>('[name="'+name+'"]')!;
    for(const name of ["store","key","secret"])input(name).value="qa-"+name;
    await act(async()=>form.querySelector<HTMLButtonElement>('[type="submit"]')!.click());
    expect(p.invoke).toHaveBeenCalledWith(expect.objectContaining({action:"connect",store:"qa-store",provider}));
    expect(input("store").value).toBe("qa-store");
    expect(input("key").value).toBe("");
    expect(input("secret").value).toBe("");
    expect(form.isConnected).toBe(true);
    await p.click('[aria-label="Đóng"]');
    await p.click('[data-native-card="'+provider+'"]');
    expect(dialog()!.querySelector<HTMLInputElement>('[name="store"]')!.value).toBe("");
  }finally{await p.unmount();}
});

it.each(["kiotviet","sapo"])("points out a pasted %s address before submitting any credentials",async provider=>{
  const p=await panel(true,"vi","@counter-"+provider);
  try{
    const form=dialog()!.querySelector("form")!;
    const input=(name:string)=>form.querySelector<HTMLInputElement>('[name="'+name+'"]')!;
    input("store").value=provider==="sapo"?"qashop.mysapo.net":"https://qashop.kiotviet.vn";
    input("key").value="qa-key";
    input("secret").value="qa-value";
    await p.click('form button[type="submit"]');
    expect(p.invoke.mock.calls.some(([b])=>b.action==="connect")).toBe(false);
    expect(input("store").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input("store"));
    const hint=form.querySelector('[role="status"]')!;
    expect(hint.id).toBe(input("store").getAttribute("aria-describedby"));
    expect(hint.textContent).toContain("qashop");
    input("store").value="QAShop";
    await act(async()=>{input("store").dispatchEvent(new Event("input",{bubbles:true}));});
    expect(input("store").getAttribute("aria-invalid")).toBe("false");
    await p.click('form button[type="submit"]');
    expect(p.invoke).toHaveBeenCalledWith(expect.objectContaining({action:"connect",store:"qashop",provider}));
    expect(input("secret").value).toBe("");
  }finally{await p.unmount();}
});

it("keeps orders with notes out of the POS menu and identifies unresolved transfers and newly added notes",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("en");
  const item={total:15000,phase:"kitchen",pickup:true};
  const source={...store,orders:[
    {...item,id:"DH001",hasInstruction:true},{...item,id:"DH002"},
    {...item,id:"DH003",transfer:{provider:"sapo",state:"unknown",destination:{store:"shop-b"}}},
    {...item,id:"DH004",sample:true},
  ]};
  const actions:string[]=[];
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const b=JSON.parse(String(init.body));actions.push(b.action);
    if(b.action==="preview")return {status:409,json:async()=>({error:{code:"check_notes"}})};
    const data=b.action==="identity"?{binding:"account"}:
      b.action==="list"?{links:[{provider:"sapo",id:"b",store:"shop-b"}],sources:[store]}:
      b.action==="catalog"?{branches:[],products:[]}:source;
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  const click=async(text:string)=>act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent===text)!.click());
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"pos",close:vi.fn()})));
    expect(dialog()?.textContent).toContain("Transfers to check (1)");
    expect(dialog()?.textContent).toContain("DH003 · Sapo Web · shop-b");
    await click("Choose an order");
    expect(dialog()?.textContent).toContain("special instructions");
    expect(dialog()?.textContent).toContain("DH001");
    const orders=Array.from(dialog()!.querySelectorAll<HTMLOptionElement>("option"),o=>o.value).filter(id=>id.startsWith("DH"));
    expect(orders).toEqual(["DH002"]);
    await pickOption('button[aria-label="Order"]',"DH002",dialog()!);
    await click("Preview order");
    expect(dialog()!.querySelector('[role="status"]')?.textContent).toMatch(/special instructions.*DH002/);
    expect(actions).not.toContain("transfer");
    expect(actions).not.toContain("checkHandoff");
  }finally{await act(async()=>root.unmount());}
});

it.each([
  ["connect","list","Connected and verified the catalog."],
  ["disconnect","details","Saved credentials removed."],
  ["applyPrices","list","Prices updated. Stock unchanged."],
])("keeps the %s receipt if %s fails and retries only the read",async(write,failure,notice)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("en");
  const link={provider:"sapo",id:"link",store:"qa-store"};
  let connected=write!=="connect",offline=true,writes=0;
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const {action}=JSON.parse(String(init.body));
    if(action===write){
      writes++;
      connected=write!=="disconnect";
      return {status:200,json:async()=>write==="connect"?link:{ok:true}};
    }
    if(writes && offline && action===failure)throw Error("timeout");
    const data=action==="identity"?{binding:"account"}:
      action==="list"?{links:connected?[link]:[],sources:[store]}:
      action==="prices"?{token:"approved",changes:[{name:"Cơm",price:30000,value:35000}]}:store;
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  const click=async(label:string)=>act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent===label)!.click());
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"sapo",close:vi.fn()})));
    if(write==="connect"){
      for(const name of ["store","key","secret"])dialog()!.querySelector<HTMLInputElement>('[name="'+name+'"]')!.value="qa-"+name;
      await click("Agree and connect");
    }else if(write==="disconnect"){
      dialog()!.querySelector("details")!.open=true;
      await click("Disconnect and remove credentials");
    }else{
      await click("Compare prices");
      await click("Apply reviewed prices · Zalo (1)");
    }
    const status=dialog()!.querySelector('[role="status"]')!.textContent!;
    expect(status).toContain(notice);
    expect(status).toContain("Connection lost.");
    expect(dialog()!.querySelector("fieldset")).toBeNull();
    offline=false;
    await act(async()=>dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click());
    expect(dialog()!.querySelector("fieldset")).toBeTruthy();
    expect(dialog()!.textContent!.includes(link.store)).toBe(connected);
    expect(writes).toBe(1);
  }finally{await act(async()=>root.unmount());}
});

it.each([
  ["submitted","details","Order #909 sent. Printing unconfirmed."],
  ["changed","list","Order changed. Update the destination first. #909"],
  ["unknown","details","Check the destination. Do not resend."],
  ["lost","list","Check the destination. Do not resend."],
  ["lost","","Check the destination. Do not resend."],
  ["stale","","DH001 · Not sent · Preview order"],
  ["stale","list","DH001 · Not sent · Preview order"],
  ["submitted","bad_receipt","Check the destination. Do not resend."],
  ["preview","branch_changed","Unconfirmed."],
  ["submitted","account_changed","Sign in"],
])("handles %s with %s without inviting a duplicate transfer",async(result,failure,notice)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("en");
  const second={...store,slot:"shop2",thread:"t2",name:"Bếp 2"};
  const order={id:"DH001",phase:"kitchen",total:40000,pickup:true,fee:0};
  const calls:string[]=[];
  let writes=0,offline=true;
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const b=JSON.parse(String(init.body));
    calls.push(b.action);
    if(b.action==="transfer"){
      writes++;
      if(result==="stale")return {status:409,json:async()=>({error:{code:"refresh"}})};
      if(result==="lost")throw Error("timeout");
      return {status:200,json:async()=>({result,...(result==="unknown"?{}:{remote:failure==="bad_receipt"?"invalid":"909"})})};
    }
    if(writes && offline && b.action===failure)throw Error("timeout");
    if(writes && failure==="account_changed" && b.action==="list")return {status:409,json:async()=>({error:{code:failure}})};
    const data=b.action==="identity"?{binding:"account"}:
      b.action==="list"?{links:[{provider:"kiotviet",id:"link",store:"qa"}],sources:[store,second]}:
      b.action==="catalog"?{products:[],branches:[{id:9,name:"Quầy"},{id:10,name:"Quầy"}]}:
      b.action==="preview"?{token:"approved",total:40000,branch:failure==="branch_changed"?"Quầy mới":"Quầy",lines:[{productCode:"CA",productName:"Canh",price:40000,quantity:1}]}:
      b.thread===second.thread?{...second,orders:writes && result!=="stale"?[]:[order]}:store;
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  const click=async(label:string)=>act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent===label)!.click());
  const status=()=>dialog()!.querySelector('[role="status"]')!.textContent!;
  const refresh=()=>act(async()=>dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click());
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"pos",close:vi.fn()})));
    await pickOption('button[aria-label="Order source"]',"1",dialog()!);
    await click("Load branches and prices");
    await pickOption('button[aria-label="Receiving branch"]',"10",dialog()!);
    await pickOption('button[aria-label="Order"]',order.id,dialog()!);
    await click("Preview order");
    if(failure==="branch_changed"){
      expect(status()).toContain(notice);
      expect(dialog()!.textContent).toContain("Load branches and prices");
      expect(dialog()!.textContent).not.toContain("Approve transfer");
      expect(calls).not.toContain("transfer");
      return;
    }
    expect(dialog()!.textContent).toContain("KiotViet Retail · qa · Quầy #10");
    await click("Approve transfer");
    expect(status()).toContain(notice);
    expect(dialog()!.textContent).not.toContain("Approve transfer");
    if(result==="stale"){
      expect(status()).not.toContain("Do not resend");
      expect(calls.filter(a=>a==="list").length).toBeGreaterThan(1);
      if(!failure)expect(dialog()!.textContent).toContain("Load branches and prices");
    }else expect(dialog()!.textContent).not.toContain("Preview order");
    if(failure==="account_changed"){
      expect(dialog()!.textContent).not.toContain("909");
      expect(dialog()!.textContent).not.toContain(second.name);
    }else if(failure==="list" || failure==="details"){
      expect(dialog()!.querySelector("fieldset")).toBeNull();
      await refresh();
      expect(status()).toContain(notice);
      offline=false;
      await refresh();
      expect(dialog()!.querySelector("fieldset")).toBeTruthy();
      expect(dialog()!.querySelector('button[aria-label="Order source"]')!.textContent).toContain(second.name);
    }
    expect(calls.filter(a=>a==="transfer")).toHaveLength(1);
  }finally{await act(async()=>root.unmount());}
});

it("lists queued and uncertain slips separately and keeps disconnect outside routine print actions",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("vi");
  const item={total:15000,phase:"kitchen",pickup:true};
  const source={...store,orders:[{...item,id:"DH011",printState:"queued"},{...item,id:"DH012",printState:"unknown"}],
    printer:{enabled:true,remembered:true,waiting:1,automatic:true,uncertain:["DH012"]}};
  const actions:string[]=[];
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const {action}=JSON.parse(String(init.body));actions.push(action);
    const data=action==="identity"?{binding:"account"}:action==="list"?{links:[],sources:[store]}:source;
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"printer",close:vi.fn()})));
    const el=dialog()!;
    expect(el.textContent).toContain("Đang chờ in 1 · DH011");
    expect(el.textContent).toContain("Phiếu cần kiểm tra tại quầy (1)");
    expect(el.textContent).toContain("Tôi đã kiểm tra · DH012");
    const stop=[...el.querySelectorAll("button")].find(b=>b.textContent==="Ngắt máy in và bỏ các phiếu chờ")!;
    const section=stop.closest("details")!;
    expect(section.open).toBe(false);
    expect(section.textContent).toContain(store.name);
    expect(section.textContent).toContain("DH011");
    expect(section.textContent).not.toContain("DH012");
    await act(async()=>section.querySelector("summary")!.click());
    expect(actions).not.toContain("posStop");
    expect(actions).not.toContain("checkHandoff");
  }finally{await act(async()=>root.unmount());}
});

it("retires a queued print notice when the counter acknowledges that order",async()=>{
  vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("ogb",undefined);
  setLocale("vi");
  let state:string|undefined;
  let prints=0;
  send.mockImplementation(async (_:string,init:RequestInit)=>{
    const b=JSON.parse(String(init.body));
    if(b.action==="posPrint"){
      expect(b.order).toBe("DH021");
      prints++;
      state="queued";
    }
    const data=b.action==="identity"?{binding:"session"}:b.action==="list"?{links:[],sources:[store]}:{
      ...store,orders:[{id:"DH020",phase:"kitchen",total:30000,pickup:true},
        {id:"DH021",phase:"kitchen",total:81000,pickup:true,printState:state}],
      printer:{enabled:true,remembered:true,automatic:false,waiting:state==="queued"?1:0,uncertain:[],
        last:state==="submitted"?{order:"DH021",state}:undefined}
    };
    return {status:200,json:async()=>data};
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(BusinessDialog,{web:true,initial:"printer",close:vi.fn()})));
    const selected=()=>Array.from(dialog()!.querySelectorAll("[data-selected-order] bdi"),node=>node.textContent);
    const amount=(value:number)=>new Intl.NumberFormat(intlLocale(),{style:"currency",currency:"VND"}).format(value);
    expect(selected()).toEqual([]);
    await pickOption('button[aria-label="Đơn hàng"]',"DH020",dialog()!);
    expect(selected()).toEqual(["DH020",amount(30000)]);
    await pickOption('button[aria-label="Đơn hàng"]',"DH021",dialog()!);
    expect(selected()).toEqual(["DH021",amount(81000)]);
    expect(prints).toBe(0);
    await act(async()=>[...dialog()!.querySelectorAll("button")].find(b=>b.textContent==="In phiếu")!.click());
    expect(dialog()?.textContent).toContain("Đã xếp in");
    expect(selected()).toEqual([]);
    state="submitted";
    await act(async()=>{await vi.advanceTimersByTimeAsync(6000);});
    expect(dialog()?.textContent).toContain("DH021 · Đã gửi tới máy in");
    expect(dialog()?.textContent).not.toContain("Đã xếp in");
    expect(prints).toBe(1);
  }finally{await act(async()=>root.unmount());vi.useRealTimers();}
});
