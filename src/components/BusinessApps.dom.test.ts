// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import {shopSearchFromLink} from "@/lib/business-link";
import {setLocale} from "@/lib/i18n";
import {BusinessDialog,useBusinessApps} from "./BusinessApps";

const {send}=vi.hoisted(()=>({send:vi.fn()}));
vi.mock("@/lib/relay-server",()=>({relayLink:()=>null,serverFetch:send}));
const store={slot:"main",thread:"t",name:"Bếp Mây",automatic:true,revision:1,authority:2,orders:[]};
function Apps({web,initial}:{web:boolean;initial?:string}){
  return useBusinessApps({web,initial,enabled:true,connected:false,category:null,search:""}).cards;
}
const dialog=()=>document.querySelector<HTMLElement>('[aria-labelledby="counter-title"]');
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
  vi.stubGlobal("ogb",web?undefined:{personalAccount:{businessApi:invoke}});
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
    await clickText("Ghép và tự in đơn mới");
    await clickText("Tắt tự in đơn mới");
    expect(dialog()?.textContent).toContain("Bật tự in khi khách chốt");
    expect(send).not.toHaveBeenCalled();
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
