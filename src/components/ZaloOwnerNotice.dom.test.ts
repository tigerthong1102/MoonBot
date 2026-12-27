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
