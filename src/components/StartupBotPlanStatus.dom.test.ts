// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { planBrowser } from "@/lib/plan-browser";
import { StartupBotPlanStatus, rememberPlanModel, useStartupBotPlan } from "./StartupBotPlanStatus";
const member={ready:true,accountId:"buyer-a",sessionScope:"native-a",email:"paid@example.test",plan:"plus",remaining:89.77,
  ends:Date.now()+86400000*27,next:Date.now()+86400000*4,models:["deepseek/deepseek-v4-flash"]};
let root:Root, host:HTMLElement;
let changed:()=>void;
const openAccount = vi.fn();
const mount=async(status:()=>Promise<unknown>,local=true)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  Object.defineProperty(window,"ogb",{configurable:true,value:{
    companion:{}, openExternal:vi.fn(async()=>{}),
    personalAccount:{onChange:(fn:()=>void)=>{changed=fn;return ()=>{}}},
    paidPlanChat:{status}
  }});
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  function Harness(){return createElement(StartupBotPlanStatus,{state:useStartupBotPlan(local),openAccount})}
  await act(async()=>root.render(createElement(Harness)));
};
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.useRealTimers()});
it("shows verified entitlement separately without input, API key, Cloud login or duplicate chat",async()=>{
  const status=vi.fn(async()=>member);
  await mount(status);
  expect(host.textContent).toContain("Startup AI Plus");
  expect(host.textContent).toContain(member.email);
  expect(host.querySelector("progress")?.value).toBe(member.remaining);
  expect(host.querySelector("textarea,select,input,a")).toBeNull();
  await act(async()=>host.querySelector("button")!.click());
  expect(status).toHaveBeenCalledTimes(2);
});
it.each([{settling:true}, {reconciling:true}, {settling:true, reconciling:true, remaining:0}])(
  "waits for a final balance and refreshes status without sending a prompt for %j", async fields=>{
    vi.useFakeTimers();
    try {
      const status=vi.fn().mockResolvedValueOnce({...member,...fields}).mockResolvedValue(member);
      await mount(status);
      expect(host.querySelector('[role="status"]')).toBeTruthy();
      expect(host.querySelector("progress,strong")).toBeNull();
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000)});
      expect(status).toHaveBeenCalledTimes(2);
      expect(host.querySelector("progress")?.value).toBe(member.remaining);
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000)});
      expect(status).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
it("distinguishes receipt review from short settlement and keeps manual refresh available", async()=>{
  vi.useFakeTimers();
  const status=vi.fn().mockResolvedValueOnce({...member,receiptReview:true,settling:true,reconciling:true})
    .mockResolvedValueOnce({...member,settling:true}).mockResolvedValue(member);
  await mount(status);
  expect(host.textContent).toContain("Usage under review.");
  expect(host.textContent).toContain(member.email);
  expect(host.querySelector("progress,[data-paid-account]")).toBeNull();
  await act(async()=>{await vi.advanceTimersByTimeAsync(10000)});
  expect(status).toHaveBeenCalledTimes(1);
  await act(async()=>host.querySelector("button")!.click());
  expect(host.textContent).not.toContain("Usage under review.");
  expect(host.querySelector('[role="status"]')).toBeTruthy();
  await act(async()=>{await vi.advanceTimersByTimeAsync(5000)});
  expect(status).toHaveBeenCalledTimes(3);
  expect(host.querySelector("progress")?.value).toBe(member.remaining);
});
it("shows the latest paid model in settings only for the verified session and period",async()=>{
  const status = vi.fn(async()=>member);
  await mount(status);
  const key = JSON.stringify([member.accountId,member.sessionScope,member.plan,member.ends]);
  await act(async()=>rememberPlanModel(key,"test/private-answer"));
  expect(host.textContent).toContain("test/private-answer");
  status.mockResolvedValueOnce({...member,sessionScope:"another-session"});
  await act(async()=>changed());
  expect(host.textContent).not.toContain("test/private-answer");
});
it("clears a previous owner immediately and discards a stale late response",async()=>{
  let release:(value:unknown)=>void=()=>{};
  const later=new Promise(resolve=>{release=resolve});
  const status=vi.fn().mockResolvedValueOnce(member).mockReturnValueOnce(later).mockResolvedValueOnce({ready:false});
  await mount(status);
  await act(async()=>host.querySelector("button")!.click());
  await act(async()=>changed());
  await act(async()=>release(member));
  expect(host.textContent).toBe("");
});
it("does not request personal account information on a remote client",async()=>{
  const status=vi.fn(async()=>member);await mount(status,false);
  expect(status).not.toHaveBeenCalled();expect(host.textContent).toBe("");
});
it("links a legacy session to personal account settings without signing out or looping on refresh",async()=>{
  const status=vi.fn().mockResolvedValueOnce({ready:false,requiresSignIn:true}).mockResolvedValueOnce(member);
  await mount(status);
  expect(host.querySelector("progress")).toBeNull();
  expect(openAccount).not.toHaveBeenCalled();
  await act(async()=>host.querySelector<HTMLButtonElement>("[data-paid-account]")!.click());
  expect(openAccount).toHaveBeenCalledTimes(1);
  expect(status).toHaveBeenCalledTimes(1);
  await act(async()=>changed());
  expect(host.querySelector("[data-paid-account]")).toBeNull();
  expect(host.querySelector("progress")?.value).toBe(member.remaining);
});
it.each([{sessionScope:undefined}, {plan:undefined}, {ends:null}, {ends:Date.now()-1}])("hides an incomplete or expired membership %j",async fields=>{
  await mount(async()=>({...member,...fields}));
  expect(host.textContent).toBe("");
});
it("does not report no plan during an outage and supports recovery",async()=>{
  const status=vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(member);
  await mount(status);
  expect(host.querySelector('[role=status]')).toBeTruthy();
  await act(async()=>host.querySelector("button")!.click());
  expect(host.querySelector("progress")).toBeTruthy();
});
it("refreshes a depleted window at its reset without focus and never polls an old boundary",async()=>{
  vi.useFakeTimers();
  try {
    const next=Date.now()+45000;
    const status=vi.fn().mockResolvedValueOnce({...member,next,exhausted:true,remaining:0})
      .mockResolvedValue({...member,next});
    await mount(status);
    expect(host.querySelector("progress")?.value).toBe(0);
    await act(async()=>{await vi.advanceTimersByTimeAsync(44999)});
    expect(status).toHaveBeenCalledTimes(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1)});
    expect(host.querySelector("progress")?.value).toBe(member.remaining);
    await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});
    expect(status).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

const advance = async(ms:number) => act(async()=>{await vi.advanceTimersByTimeAsync(ms)});
const windowEvent = async(name:string) => act(async()=>{window.dispatchEvent(new Event(name))});
it.each(["starter","plus","pro","super","max","ultra"])("picks up a delayed %s grant and stops polling",async plan=>{
  vi.useFakeTimers();
  const status=vi.fn().mockResolvedValueOnce({ready:false}).mockResolvedValue({...member,plan});
  await mount(status);
  expect(host.textContent).toBe("");
  await advance(5000);
  expect(host.textContent).toContain("Startup AI "+plan[0]!.toUpperCase()+plan.slice(1));
  await advance(180000);
  expect(status).toHaveBeenCalledTimes(2);
});
it("bounds inactive checks, pauses when blurred and aborts a stale activation after switching owners",async()=>{
  vi.useFakeTimers();
  const status=vi.fn().mockResolvedValue({ready:false});
  await mount(status);
  for (const delay of [5000,15000,40000,60000,180000]) await advance(delay);
  expect(status).toHaveBeenCalledTimes(5);
  await windowEvent("focus");
  await windowEvent("blur");
  await advance(180000);
  expect(status).toHaveBeenCalledTimes(6);
  await windowEvent("focus");
  let release!:(value:unknown)=>void;
  status.mockReturnValueOnce(new Promise(resolve=>{release=resolve}));
  await advance(5000);
  await advance(180000);
  expect(status).toHaveBeenCalledTimes(8);
  status.mockResolvedValue({ready:false,requiresSignIn:true});
  await act(async()=>changed());
  await act(async()=>release(member));
  await advance(180000);
  expect(host.textContent).not.toContain(member.email);
  expect(host.querySelector("[data-paid-account]")).toBeTruthy();
  expect(status).toHaveBeenCalledTimes(9);
});
it.each(["open", "openBilling", "openCredits"] as const)("checks an unchanged tier on return from %s until the upgrade arrives",async action=>{
  vi.useFakeTimers();
  vi.stubEnv("VITE_STARTUPBOT_AI_BILLING_ORIGIN","https://billing-test.startupbot.ai");
  vi.stubEnv("VITE_STARTUPBOT_AI_PILOT",undefined);
  const status=vi.fn().mockResolvedValue(member);
  await mount(status);
  await act(async()=>{planBrowser({},true,()=>{throw Error("open failed")})![action]()});
  await windowEvent("blur");
  await advance(180000);
  expect(status).toHaveBeenCalledTimes(1);
  await windowEvent("focus");
  expect(host.textContent).toContain("Startup AI Plus");
  status.mockResolvedValue({...member,plan:"ultra"});
  await advance(5000);
  await advance(180000);
  expect(host.textContent).toContain("Startup AI Ultra");
  expect(status).toHaveBeenCalledTimes(3);
});

it("invalidates a background session before resuming any balance checks",async()=>{
  vi.useFakeTimers();
  const status=vi.fn().mockResolvedValueOnce({...member,settling:true}).mockResolvedValue({ready:false,requiresSignIn:true});
  await mount(status);
  await windowEvent("blur");
  await advance(20000);
  expect(status).toHaveBeenCalledTimes(1);
  await act(async()=>changed());
  expect(host.textContent).not.toContain(member.email);
  await advance(30000);
  expect(status).toHaveBeenCalledTimes(1);
  await windowEvent("focus");
  expect(status).toHaveBeenCalledTimes(2);
  expect(host.querySelector("[data-paid-account]")).toBeTruthy();
});

it.each([
  [undefined,"Current period ends"], [true,"Auto-renews"], [false,"Expires without renewal"],
] as const)("shows the actual renewal state on desktop for %s",async (autoRenew,label)=>{
  await mount(async()=>({...member,plan:"pro",autoRenew}));
  expect(host.textContent).toContain("Startup AI Pro");
  expect(host.textContent).toContain(label);
});
