// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import {setLocale} from "@/lib/i18n";
import {request} from "@/lib/zalo-shop-client";
import {ZaloOwnerNotice} from "./ZaloOwnerNotice";

vi.mock("@/lib/zalo-shop-client",()=>({request:vi.fn()}));
afterEach(()=>{
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setLocale("en");
  document.body.replaceChildren();
});

it.each(["en","vi"] as const)("shows a private, actionable alert and clears after another device replies (%s)",async locale=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  setLocale(locale);
  const notify=vi.fn(),review=vi.fn();
  vi.stubGlobal("Notification",class {
    static permission="granted";
    close=vi.fn();
    constructor(title:string,body:unknown){notify(title,body);}
  });
  let hidden=false;
  vi.spyOn(document,"hidden","get").mockImplementation(()=>hidden);
  const entry={id:"YC-private",thread:"shop-private",kind:"question",count:1};
  let pending=false;
  vi.mocked(request).mockImplementation(async(_web,body)=>{
    if(body.action==="identity")return Response.json({binding:locale});
    expect(body).toEqual({action:"attention",binding:locale});
    return Response.json(pending?{...entry,connected:true,customer:"private name"}:{count:0,connected:true});
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async()=>root.render(createElement(ZaloOwnerNotice,{web:true,review})));
    expect(document.body.textContent).toBe("");
    hidden=true;pending=true;
    await act(()=>vi.advanceTimersByTimeAsync(20000));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(notify.mock.calls)).not.toContain("private");
    await act(()=>vi.advanceTimersByTimeAsync(60000));
    expect(notify).toHaveBeenCalledTimes(1);
    hidden=false;
    await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    const alert=document.querySelector<HTMLButtonElement>("[data-zalo-attention]")!;
    expect(alert.textContent).toContain(locale==="vi"?"Khách đang chờ bạn trả lời":"A customer needs your help");
    expect(alert.textContent).not.toContain("private");
    alert.click();
    expect(review).toHaveBeenCalledWith({...entry,binding:locale});
    pending=false;
    await act(()=>vi.advanceTimersByTimeAsync(20000));
    expect(document.querySelector("[data-zalo-attention]")).toBeNull();
  } finally {await act(async()=>root.unmount());}
});

it("keeps an in-app payment warning without asking for permission and clears it on an account change",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("ogb",{personalAccount:{state:async()=>"signed-in"}});
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  setLocale("vi");
  const notify=vi.fn(),permission=vi.fn();
  vi.stubGlobal("Notification",class {
    static permission="denied";
    static requestPermission=permission;
    constructor(){notify();}
  });
  vi.spyOn(document,"hidden","get").mockReturnValue(false);
  vi.spyOn(document,"hasFocus").mockReturnValue(false);
  let signedIn=true;
  vi.mocked(request).mockImplementation(async(_web,body)=>{
    if(!signedIn)return Response.json({error:{code:"account_changed"}},{status:409});
    return Response.json(body.action==="identity"?{binding:"one"}:
      {connected:true,id:"DH001",thread:"private",kind:"payment",count:2});
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async()=>root.render(createElement(ZaloOwnerNotice,{web:false,review:vi.fn()})));
    expect(document.body.textContent).toContain("Kiểm tra tiền khách báo đã chuyển");
    expect(notify).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
    signedIn=false;
    await act(()=>vi.advanceTimersByTimeAsync(20000));
    expect(document.body.textContent).toBe("");
  } finally {await act(async()=>root.unmount());}
});

it("waits for desktop sign-in, clears on sign-out and resumes with a fresh shop binding",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  vi.spyOn(document,"hidden","get").mockReturnValue(false);
  let owner:string|null=null;
  const listeners=new Set<()=>void>();
  const change=async(next:string|null)=>act(async()=>{
    owner=next;
    for(const listener of listeners)listener();
  });
  const state=vi.fn(async()=>owner);
  vi.stubGlobal("ogb",{personalAccount:{state,onChange:(callback:()=>void)=>{
    listeners.add(callback);
    return ()=>listeners.delete(callback);
  }}});
  const pending=Promise.withResolvers<Response>();
  const alert={connected:true,id:"order",thread:"shop",kind:"payment",count:1};
  const calls=vi.mocked(request).mockClear().mockImplementation(async(_web,body)=>{
    if(body.action==="identity")return Response.json({binding:owner});
    return body.binding==="second"?pending.promise:Response.json(alert);
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async()=>root.render(createElement(ZaloOwnerNotice,{web:false,review:vi.fn()})));
    await act(()=>vi.advanceTimersByTimeAsync(120000));
    await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect(calls).not.toHaveBeenCalled();
    await change("first");
    expect(document.querySelector("[data-zalo-attention]")).not.toBeNull();
    await act(()=>vi.advanceTimersByTimeAsync(20000));
    expect(calls.mock.calls.map(([,body])=>body)).toEqual([
      {action:"identity"},{action:"attention",binding:"first"},{action:"attention",binding:"first"},
    ]);
    await change(null);
    expect(document.body.textContent).toBe("");
    await act(()=>vi.advanceTimersByTimeAsync(60000));
    expect(calls).toHaveBeenCalledTimes(3);
    await change("second");
    expect(calls.mock.calls.at(-1)?.[1]).toEqual({action:"attention",binding:"second"});
    await change(null);
    await act(async()=>{pending.resolve(Response.json(alert));});
    expect(document.body.textContent).toBe("");
    const late=Promise.withResolvers<string|null>();
    state.mockReturnValueOnce(late.promise);
    await change("third");
    await change(null);
    await act(async()=>{late.resolve("third");});
    expect(calls).toHaveBeenCalledTimes(5);
  } finally {await act(async()=>root.unmount());}
  expect(listeners.size).toBe(0);
});
