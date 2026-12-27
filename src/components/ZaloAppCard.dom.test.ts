// @vitest-environment happy-dom
import { act,createElement } from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloAppCard, matchesZalo } from "./ZaloAppCard";
import { appFaces } from "./SidebarConnectApps";
import { bundledLogo } from "@/lib/app-marks";

const { probe } = vi.hoisted(() => ({ probe:vi.fn() }));
vi.mock("@/state/api", async original=>({...await original<typeof import("@/state/api")>(),api:probe}));
vi.mock("./ZaloOaPilot",()=>({ZaloOaPilot:()=>"OA OpenAPI"}));
vi.mock("./ZaloSandbox",()=>({ZaloSandbox:()=>"Demo"}));

afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();setLocale("en");document.body.replaceChildren();});

it("uses a bundled Zalo mark for Vietnamese suggestions and matches the official service and categories",()=>{
  setLocale("vi");
  const face=appFaces([],new Map())[0]!;
  expect(face.slug).toBe("zalo");
  expect(bundledLogo(face)?.hex).toBe("0068FF");
  expect(bundledLogo({domain:"chat.zalo.me",label:"Zalo"})).toBe(bundledLogo(face));
  expect(bundledLogo({domain:"zalo.me.example.org",label:"Zalo"})).toBeNull();
  expect(matchesZalo("ZALO api",null)).toBe(true);
  expect(matchesZalo("oa","Communication")).toBe(true);
  expect(matchesZalo("","Files")).toBe(false);
  expect(matchesZalo("slack",null)).toBe(false);
});

it("pins Zalo ahead of existing connections for Vietnamese storefronts without duplicates",()=>{
  setLocale("vi");
  const cards=new Map(["slack","github","gmail","zalo"].map(slug=>[slug,{slug,label:slug,domain:null,logo:null}]));
  expect(appFaces([...cards.keys()],cards).map(f=>f.slug)).toEqual(["zalo","slack","github"]);
});

it("keeps English labels while prioritizing Zalo on a device using the Vietnam region",()=>{
  setLocale("en");
  vi.stubGlobal("navigator",{language:"en-VN"});
  const cards=new Map([["github",{slug:"github",label:"GitHub",domain:null,logo:null}]]);
  expect(appFaces(["github"],cards).map(f=>f.slug).slice(0,2)).toEqual(["zalo","github"]);
  expect(document.documentElement.lang).not.toBe("vi");
});

it.each([false,true])("opens one Zalo setup and only permits local API entry on eligible desktop (browser %s)",async web=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("location",new URL("http://127.0.0.1:9001"));
  vi.stubGlobal("ogb",web?undefined:{remoteClient:{active:false}});
  setLocale("vi");
  probe.mockImplementation(async(path:string,init:RequestInit)=>{
    if(path==="/api/zalo-official/probe")return {enabled:true,ownerDiscoveryPilot:true};
    const body=JSON.parse(String(init.body));
    if(body.action==="list")return {state:"list",items:[]};
    if(body.action==="connect")return {state:"invalid-token"};
    throw Error("unexpected request");
  });
  const root=createRoot(document.body.appendChild(document.createElement("div")));
  try{
    await act(async()=>root.render(createElement(ZaloAppCard,{web})));
    const entry=document.querySelector<HTMLButtonElement>('[data-native-card="zalo"] button')!;
    expect(entry.querySelector("svg[data-zalo-logo]")).toBeTruthy();
    expect(entry.textContent).toContain("Kết nối");
    await act(async()=>{entry.click();await import("./ZaloConnectDialog");});
    await vi.waitFor(()=>expect(document.querySelector("#zalo-connect-title")).toBeTruthy());
    const dialog=document.querySelector<HTMLElement>('[aria-labelledby="zalo-connect-title"]')!;
    if(web){
      expect(dialog.querySelector("input[type=password]")).toBeNull();
      expect(probe).not.toHaveBeenCalled();
      expect(dialog.textContent).toContain("Demo");
    }else{
      const input=dialog.querySelector<HTMLInputElement>("input[type=password]")!;
      expect(input.autocomplete).toBe("off");
      await vi.waitFor(()=>expect(input.disabled).toBe(false));
      expect(probe.mock.calls).toHaveLength(2);
      const paste=(text:string)=>{
        const event=new Event("paste",{bubbles:true,cancelable:true});
        Object.defineProperty(event,"clipboardData",{value:{getData:()=>text}});
        input.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      };
      await act(async()=>paste("not-a-bot-token"));
      expect(probe.mock.calls).toHaveLength(2);
      await act(async()=>paste(" 17:synthetic-only "));
      expect(probe.mock.calls).toHaveLength(3);
      expect(input.value).toBe("");
      expect(JSON.parse(probe.mock.calls.at(-1)?.[1].body)).toEqual({action:"connect",token:"17:synthetic-only"});
      input.value="17:synthetic-only";
      await act(async()=>{input.form!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));});
      expect(input.value).toBe("");
      expect(probe.mock.calls.at(-1)?.[0]).toBe("/api/zalo-official/owner-discovery");
      expect(dialog.innerHTML).not.toContain("synthetic-only");
      expect(dialog.textContent).toContain("OA OpenAPI");
    }
    await act(async()=>{dialog.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));});
    expect(document.querySelector("#zalo-connect-title")).toBeNull();
  }finally{await act(async()=>root.unmount());}
});
