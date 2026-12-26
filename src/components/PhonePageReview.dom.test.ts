// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,it,expect,vi} from "vitest";
import {api} from "@/state/api";
import {PhonePageReview} from "./PhonePageReview";
vi.mock("@/state/api",async load=>({...await load<object>(),api:vi.fn()}));
vi.mock("@/state/store-ref",()=>({useStoreRef:()=>({state:()=>({bots:[],transcriptGeneration:{}}),dispatch:vi.fn()})}));
vi.mock("@/lib/i18n",()=>({t:(k:string)=>k}));
let cleanup=()=>{};afterEach(()=>{cleanup();vi.clearAllMocks();vi.unstubAllGlobals();});
it("shows only review intent and no Share invocation",async()=>{
  const container=document.createElement("div");document.body.append(container);const root=createRoot(container);cleanup=()=>{act(()=>root.unmount());container.remove();};
  const c={id:"de305d54-75b4-431b-adb2-eb6b9e546014",device:"phone",bot:"bot",thread:"t",message:"m",title:"Fixture",rev:2,doc:"a".repeat(64),manifest:"b".repeat(64),visibility:"owner",state:"pending"};
  let done=false;const calls:string[]=[];vi.mocked(api).mockImplementation(async path=>{calls.push(path);if(path.endsWith("/devices/phone"))return {enabled:true,connected:true};if(path.endsWith("/review")){done=true;return{state:"reviewed"};}if(path.endsWith("/page-publication-review"))return{requests:done?[]:[c]};throw Error("unexpected");});
  await act(async()=>root.render(createElement(PhonePageReview,{device:"phone"})));
  const tap=async(label:string)=>{const b=[...container.querySelectorAll("button")].find(x=>x.textContent?.trim()===label);expect(b).toBeTruthy();await act(async()=>b?.click());};
  await tap("pageReview.queue");await tap("pageReview.mark");expect(container.textContent).toContain("pageReview.reviewed");expect(calls.every(x=>x.includes("/api/local/page-publication-review"))).toBe(true);
});

it("private action requires inert exact preview and clears it on Mac scope invalidation",async()=>{
 const el=document.createElement("div");document.body.append(el);const root=createRoot(el);cleanup=()=>{act(()=>root.unmount());el.remove();};
 const c={id:"de305d54-75b4-431b-adb2-eb6b9e546014",device:"phone",bot:"bot",thread:"t",message:"m",title:"Fixture",rev:2,doc:"a".repeat(64),manifest:"b".repeat(64),visibility:"owner",state:"pending"};
 let invalidation=()=>{},done=false;
 vi.stubGlobal("ogb",{onPageReviewInvalidated:(fn:()=>void)=>{invalidation=fn;return()=>{};}});
 vi.mocked(api).mockImplementation(async path=>{if(path.endsWith("/devices/phone"))return{enabled:true,connected:true};if(path.endsWith("/preview"))return{...c,html:"<script>inert</script><p>Fixture</p>"};if(path.endsWith("/publish")){done=true;return{state:"published"};}if(path.endsWith("/private-page-publication"))return{requests:done?[]:[c]};throw Error("unexpected");});
 await act(async()=>root.render(createElement(PhonePageReview,{device:"phone",publishing:true})));
 const button=(label:string)=>[...el.querySelectorAll("button")].find(x=>x.textContent?.trim()===label)!;
 const tap=async(label:string)=>{expect(button(label)).toBeTruthy();await act(async()=>button(label).click());};
 await tap("privatePublish.queue");expect(button("privatePublish.publish").disabled).toBe(true);
 await tap("privatePublish.preview");expect(el.querySelector("script")).toBeNull();expect(el.querySelector("pre")?.textContent).toContain("<script>inert</script>");
 await act(async()=>invalidation());expect(el.querySelector("pre")).toBeNull();
 await tap("privatePublish.queue");await tap("privatePublish.preview");await tap("privatePublish.publish");expect(el.textContent).toContain("privatePublish.published");
});
