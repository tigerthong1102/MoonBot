// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,it,expect,vi} from "vitest";
import {api, ApiError} from "@/state/api";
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

it.each(["Mac", "workspace"])("clears V1 and rejects late open and review responses when the %s context changes", async source => {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  const card = {
    id: "de305d54-75b4-431b-adb2-eb6b9e546014", device: "phone", bot: "bot", thread: "t", message: "m",
    title: "Previous session", rev: 2, doc: "a".repeat(64), manifest: "b".repeat(64), visibility: "owner", state: "pending",
  };
  let invalidate = () => {}, changeWorkspace = () => {};
  vi.stubGlobal("ogb", {
    onPageReviewInvalidated: (fn: () => void) => { invalidate = fn; return () => {}; },
    workspaces: { onChanged: (fn: () => void) => { changeWorkspace = fn; return () => {}; } },
  });
  const opened = Promise.withResolvers<typeof card>();
  const reviewed = Promise.withResolvers<{state: string}>();
  const base = "/api/local/page-publication-review";
  const request = base + "/requests/" + card.id;
  let grants = 0;
  vi.mocked(api).mockImplementation(async path => {
    if (path === base + "/devices/phone") return {enabled: ++grants === 1, connected: true};
    if (path === base) return {requests: [card]};
    if (path === request) return opened.promise;
    if (path === request + "/review") return reviewed.promise;
    throw Error("unexpected");
  });
  const tap = async (label: string) => {
    const button = [...el.querySelectorAll("button")].find(node => node.textContent?.trim() === label);
    expect(button).toBeTruthy();
    await act(async () => button!.click());
  };
  await act(async () => root.render(createElement(PhonePageReview, {device: "phone"})));
  await tap("pageReview.queue");
  expect(el.textContent).toContain(card.title);
  await tap("pageReview.open");
  await tap("pageReview.mark");
  const signals = vi.mocked(api).mock.calls.filter(([path]) => path.startsWith(request)).map(([, init]) => init?.signal);
  expect(signals.map(signal => signal?.aborted)).toEqual([false, false]);
  await act(async () => {
    if (source === "Mac") invalidate();
    else changeWorkspace();
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true]);
  });
  expect(grants).toBe(2);
  expect(el.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(el.textContent).not.toContain(card.title);
  await act(async () => {
    opened.resolve(card);
    reviewed.resolve({state: "reviewed"});
  });
  expect(el.textContent).not.toContain(card.title);
  expect(el.textContent).not.toContain("pageReview.reviewed");
  expect(el.textContent).not.toContain("pageReview.open");
  expect(vi.mocked(api).mock.calls.filter(([path]) => path === base)).toHaveLength(1);
});

it.each([false, true])("refreshes an offline phone's grant only from host proof on reconnect (publishing=%s)", async publishing => {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  const base = publishing ? "/api/local/private-page-publication" : "/api/local/page-publication-review";
  let greeted = false;
  vi.mocked(api).mockImplementation(async () => ({enabled: false, connected: greeted}));
  const render = async (presence: string[]) => {
    await act(async () => root.render(createElement(PhonePageReview, {device: "phone", publishing, presence})));
    return el.querySelector<HTMLButtonElement>('[role="switch"]')!;
  };
  expect((await render([])).disabled).toBe(true);
  expect((await render(["other"])).disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  expect((await render(["phone"])).disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  greeted = true;
  expect((await render(["phone"])).disabled).toBe(false);
  expect((await render(["phone", "other"])).getAttribute("aria-checked")).toBe("false");
  expect(api).toHaveBeenCalledTimes(3);
  greeted = false;
  expect((await render([])).disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(4);
  for (const [path, init] of vi.mocked(api).mock.calls) {
    expect(path).toBe(base + "/devices/phone");
    expect(init?.method ?? "GET").toBe("GET");
  }
});

it.each([false, true])("rechecks failed reconnect proof once on a later poll (publishing=%s)", async publishing => {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  const render = async (presence: string[]) => {
    await act(async () => root.render(createElement(PhonePageReview, {device: "phone", publishing, presence})));
    return el.querySelector<HTMLButtonElement>('[role="switch"]');
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(api).mockReset();
  const pending = Promise.withResolvers<{enabled: boolean; connected: boolean}>();
  vi.mocked(api)
    .mockResolvedValueOnce({enabled: false, connected: false})
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce({enabled: false, connected: true})
    .mockResolvedValueOnce({enabled: false, connected: false})
    .mockRejectedValue(new Error("proof unavailable"));
  expect((await render([]))?.disabled).toBe(true);
  expect(await render(["phone"])).toBeNull();
  expect(await render(["phone"])).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
  await act(async () => pending.reject(publishing ? new ApiError("temporarily unavailable", 404) : new Error("connection lost")));
  expect(el.querySelector('[role="switch"]')).toBeNull();
  expect((await render(["phone"]))?.disabled).toBe(false);
  expect((await render(["phone", "other"]))?.disabled).toBe(false);
  expect(api).toHaveBeenCalledTimes(3);
  expect((await render([]))?.disabled).toBe(true);
  for (let i = 0; i < 4; i++) expect(await render(["phone"])).toBeNull();
  expect(api).toHaveBeenCalledTimes(6);
  for (const [, init] of vi.mocked(api).mock.calls) expect(init?.method ?? "GET").toBe("GET");
});

it.each([false, true])("recovers an online proof even if the offline read is still running (publishing=%s)", async publishing => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  const render = async (presence: string[]) => {
    await act(async () => root.render(createElement(PhonePageReview, {device: "phone", publishing, presence})));
    return el.querySelector<HTMLButtonElement>('[role="switch"]');
  };
  const offline = Promise.withResolvers<{enabled: boolean; connected: boolean}>();
  const calls = vi.mocked(api).mockReset()
    .mockResolvedValueOnce({enabled: false, connected: true})
    .mockImplementationOnce(() => offline.promise)
    .mockRejectedValueOnce(new ApiError("proof not ready", 404))
    .mockResolvedValueOnce({enabled: false, connected: true});
  expect((await render(["phone"]))?.disabled).toBe(false);
  expect(await render([])).toBeNull();
  const signal = calls.mock.calls[1]?.[1]?.signal;
  expect(await render(["phone"])).toBeNull();
  expect(signal?.aborted).toBe(true);
  await act(async () => offline.resolve({enabled: true, connected: false}));
  expect(el.querySelector('[role="switch"]')).toBeNull();
  expect((await render(["phone"]))?.disabled).toBe(false);
  expect((await render(["phone"]))?.getAttribute("aria-checked")).toBe("false");
  expect(api).toHaveBeenCalledTimes(4);
  for (const [, init] of calls.mock.calls) expect(init?.method ?? "GET").toBe("GET");
});

it.each([false, true])("lets an already online phone retry a failed initial grant read without writing (publishing=%s)", async publishing => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  const base = publishing ? "/api/local/private-page-publication" : "/api/local/page-publication-review";
  const label = publishing ? "privatePublish.grant" : "pageReview.grant";
  const pending = Promise.withResolvers<{enabled: boolean; connected: boolean}>();
  const calls = vi.mocked(api).mockReset()
    .mockRejectedValueOnce(new Error("connection lost"))
    .mockImplementationOnce(() => pending.promise);
  const render = () => act(async () => root.render(createElement(PhonePageReview, {device: "phone", publishing, presence: ["phone"]})));
  await render();
  await render();
  expect(calls).toHaveBeenCalledTimes(1);
  expect(el.querySelector('[role="switch"]')).toBeNull();
  expect(el.textContent).toContain(label);
  expect(el.querySelector('[role="status"]')?.textContent).toContain("pageReview.unavailable");
  const retry = el.querySelector("button");
  expect(retry?.textContent).toBe("common.tryAgain");
  await act(async () => retry!.click());
  expect(el.querySelector("button")).toBeNull();
  await render();
  expect(calls).toHaveBeenCalledTimes(2);
  await act(async () => pending.resolve({enabled: false, connected: true}));
  const toggle = el.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(toggle?.disabled).toBe(false);
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  expect(el.querySelector('[role="status"]')).toBeNull();
  for (const [path, init] of calls.mock.calls) {
    expect(path).toBe(base + "/devices/phone");
    expect(init?.method ?? "GET").toBe("GET");
  }
});

it("keeps an unsupported grant endpoint hidden", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); };
  vi.mocked(api).mockReset().mockRejectedValue(new ApiError("unsupported", 404));
  await act(async () => root.render(createElement(PhonePageReview, {device: "phone", presence: ["phone"]})));
  expect(el.childElementCount).toBe(0);
  expect(api).toHaveBeenCalledTimes(1);
});

it("discards a late manual grant retry after switching phones", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  cleanup = () => { act(() => root.unmount()); el.remove(); };
  const pending = Promise.withResolvers<{enabled: boolean; connected: boolean}>();
  const calls = vi.mocked(api).mockReset()
    .mockRejectedValueOnce(new Error("connection lost"))
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce({enabled: false, connected: true});
  const presence = ["one", "two"];
  const render = (device: string) => act(async () => root.render(createElement(PhonePageReview, {device, presence})));
  await render("one");
  await act(async () => el.querySelector("button")!.click());
  await render("two");
  expect(calls.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => pending.resolve({enabled: true, connected: true}));
  expect(el.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(el.textContent).not.toContain("pageReview.queue");
  expect(calls).toHaveBeenCalledTimes(3);
  for (const [, init] of calls.mock.calls) expect(init?.method ?? "GET").toBe("GET");
});
