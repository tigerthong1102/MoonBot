// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";
import { changeDraftAttachmentPending, getDraft, restoreComposerDraft } from "@/lib/drafts";
import { setCallMode } from "@/lib/call-mode";
import { t } from "@/lib/i18n";

const fixture = vi.hoisted(() => ({
  advanced: false,
  connected: false,
  instancesLoaded: true,
  dispatch: vi.fn(),
  call: null as Record<string, unknown> | null,
  groupCall: null as Record<string, unknown> | null,
  liveCall: null as unknown,
}));
const ENGINE = "claude-3f0c2b1e-9d1a-4c55-8a51-0a3a6f1e2b7c";
const subscribed = {
  instanceId:ENGINE,driverKind:"claudeAgent",displayName:"Claude",access:"subscription",
  snapshot:{state:"available",authenticated:true,account:{email:"buyer@example.test"}},
  models:{default:"fake",options:[{id:"fake",label:"Test"}]},
};
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, bots: [bot, peer], liveCall: fixture.liveCall, instancesLoaded:fixture.instancesLoaded,
      config:fixture.connected?{automaticRecovery:{enabled:false}}:null, instances:fixture.connected?[subscribed]:[{
      instanceId: ENGINE, driverKind: "claudeAgent", displayName: "Claude", capabilities: { agentsMcp: true },
    }] },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => fixture.advanced, setAdvancedMode: vi.fn() }));
vi.mock("./CallView", () => ({ CallButton: (props: Record<string, unknown>) => {
  fixture.call = props;
  return null;
} }));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("./GroupCallView", () => ({ GroupCallButton: (props: Record<string, unknown>) => {
  fixture.groupCall = props;
  return null;
} }));

import { Composer } from "./Composer";
import { usePaidTranscript } from "./paid-transcript";
import { visibleMessages } from "@/state/store";

const bot: Bot = {
  id: "atlas", threadId: "atlas-thread", name: "Atlas", title: "", description: "",
  color: "purple", notifications: false, unread: false, busy: false, messages: [], approvalMode: "ask",
  modelSelection: { instanceId: ENGINE, model: "fake" },
};
const peer: Bot = { ...bot, id: "juniper", threadId: "juniper-thread", name: "Juniper", color: "teal" };
const room: Group = {
  id: "room", threadId: "room-thread", name: "Launch planning", memberIds: [bot.id, peer.id],
  defaultResponder: { kind: "member", botId: bot.id }, bulletin: "", unread: false,
  createdAt: 1, setupCompletedAt: 1, messages: [],
};

let root: Root;
let container: HTMLDivElement;
const render = (props: Parameters<typeof Composer>[0]) => flushSync(() => root.render(createElement(Composer, props)));
const plus = () => container.querySelector<HTMLElement>("[data-composer-plus]")?.closest("button") ?? null;
const menu = () => document.body.querySelector<HTMLElement>('[data-sidebar-popover-menu="anchored"]');
const item = (key: string) => document.body.querySelector<HTMLButtonElement>(`[data-menu-key="${key}"]`);
const click = (element: Element | null) => {
  if (!element) throw new Error("nothing to click");
  flushSync(() => (element as HTMLElement).click());
};
function openPlus() {
  click(plus());
  expect(menu()).not.toBeNull();
}

beforeEach(() => {
  vi.stubGlobal("fetch", async () => Response.json({}));
  fixture.advanced = false;
  fixture.connected = false;
  fixture.instancesLoaded = true;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 767.98px"), addEventListener() {}, removeEventListener() {} }));
  fixture.liveCall = null;
  setCallMode("turns");
  fixture.call = null;
  fixture.groupCall = null;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  for (const id of [`bot:${bot.id}:${bot.threadId}`, `group:${room.id}:${room.threadId}`]) restoreComposerDraft(id, { text: "", attachments: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the phone composer", () => {
  it("shows only the paperclip and the pill in Simple mode, with an inverse voice button", () => {
    render({ bot });
    expect(plus()?.querySelector(".lucide-paperclip")).toBeTruthy();
    expect(fixture.call).toMatchObject({ placement: "composer", inverse: true });
    expect(fixture.call?.fill).toBeUndefined();
    openPlus();
    expect([...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"))).not.toContain("place");
  });

  it.each([false, true])("keeps plain canvas behind the whole row in both modes (advanced: %s), the paperclip as well as the pill", (advanced) => {
    fixture.advanced = advanced;
    render({ bot });
    const backdrop = container.querySelector("[data-composer-backdrop]")!.className.split(" ");
    expect(backdrop).toEqual(expect.arrayContaining(["bg-app", "top-0", "-bottom-3"]));
    expect(backdrop).not.toContain("top-1/2");
  });

  it("moves Advanced mode's row of buttons into the paperclip", () => {
    fixture.advanced = true;
    vi.stubGlobal("ogb", { remoteClient: { active: false } });
    render({ bot });
    expect(container.querySelector('button[aria-label="Attach a file"]')).toBeNull();
    expect(container.querySelector('[aria-label^="Ask for approval for"]')).toBeNull();
    expect(container.querySelector('[data-testid="place-chip"]')).toBeNull();
    expect(fixture.call).toMatchObject({ inverse: true });
    openPlus();
    const keys = [...menu()!.querySelectorAll("[data-menu-key]")].map((row) => row.getAttribute("data-menu-key"));
    expect(keys).toEqual(expect.arrayContaining(["attach", "teach", "place", "approval", "call:turns", "call:live"]));
    expect(item("place")?.textContent).toContain("Works on");
    click(item("apps"));
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "togglePlugins", open: true, surface: "apps" });
  });

  it("gives Advanced mode on a wider screen its quiet footer paperclip instead of the round one", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: !query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    fixture.advanced = true;
    render({ bot });
    expect(container.querySelector("[data-composer-tools] [data-composer-plus]")).not.toBeNull();
    expect(container.querySelector("[data-composer-plus]")!.className.split(" ")).toContain("size-8");
    expect(fixture.call?.inverse).toBe(false);
    expect(fixture.call?.modeMenu).toBe(false);
  });
});

const desktopPeriod = {sessionScope:"native-a", plan:"plus", ends:Date.now()+86400000};
it("uses Plus for the built-in greeting without a provider and keeps an explicit source change", async () => {
  const profile: Bot = {...bot, threadId:"plus-first-login", defaultBot:{}, messages:[
    {id:"welcome", at:1, role:"bot", kind:"options", parentId:null, helperIntro:true},
    {id:"hints", at:2, role:"bot", kind:"text", parentId:"welcome", helperFollowup:{ai:"none",apps:[],bots:0,routines:0}},
  ]};
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  let changed!: () => void;
  const status = vi.fn().mockResolvedValueOnce({ready:false, requiresSignIn:true})
    .mockResolvedValue({...desktopPeriod,ready:true,accountId:"new-owner",remaining:100,models:["openrouter/auto"]});
  const start = vi.fn(async (request: {accountId:string; streamId:string}) => request);
  const signOut = vi.fn();
  vi.stubGlobal("ogb", {
    personalAccount:{onChange:(callback:()=>void) => {changed=callback;return ()=>{};},signOut},
    paidPlanChat:{status, start, prepare:async()=>({prepared:true}), onStream:()=>()=>{}, cancel:vi.fn()},
  });
  const trigger = () => container.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button");
  flushSync(()=>root.render(createElement(Chat)));
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-account]")).toBeTruthy());
  click(container.querySelector("[data-paid-account]"));
  expect(fixture.dispatch).toHaveBeenCalledWith({type:"toggleAppSettings",open:true,section:"account"});
  expect(signOut).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  flushSync(()=>changed());
  await vi.waitFor(()=>expect(trigger()?.textContent).toContain("Smart Auto"));
  expect(container.querySelector("[data-paid-account]")).toBeNull();
  click(trigger());
  click(container.querySelector("[data-paid-use-own]"));
  flushSync(()=>root.render(createElement(Chat,{key:"reopen"})));
  await vi.waitFor(()=>expect(trigger()?.textContent).toContain("Startup AI Plan"));
  expect(start).not.toHaveBeenCalled();
});

it("restores ordinary messages when a paid composer gives way to a read-only thread", async () => {
  const writable: Bot = {...bot, threadId:"paid-before-view", defaultBot:{}, messages:[
    {id:"welcome", at:1, role:"bot", kind:"options", parentId:null, helperIntro:true},
  ]};
  const shared: Bot = {...bot, threadId:"shared-view", messages:[
    {id:"earlier", at:2, role:"user", kind:"text", text:"Shared history", parentId:null},
  ]};
  vi.stubGlobal("ogb", {paidPlanChat:{
    status:async()=>({...desktopPeriod, ready:true, accountId:"view-switch", remaining:100, models:["openrouter/auto"]}),
    start:vi.fn(), prepare:async()=>({prepared:true}), onStream:()=>()=>{}, cancel:vi.fn(),
  }});
  function Chat({readOnly}: {readOnly:boolean}) {
    const profile = readOnly ? shared : writable;
    const {bot:shown, transcript} = usePaidTranscript(profile);
    return createElement("section", null,
      createElement("output", {"data-mode":transcript.paidMode ? "paid" : "ordinary"}, visibleMessages(shown).map(m=>m.text).join("|")),
      readOnly ? null : createElement(Composer, {bot:profile, paidTranscript:transcript}));
  }
  flushSync(()=>root.render(createElement(Chat, {readOnly:false})));
  await vi.waitFor(()=>expect(container.querySelector("output")?.dataset.mode).toBe("paid"));
  flushSync(()=>root.render(createElement(Chat, {readOnly:true})));
  expect(container.querySelector("output")?.dataset.mode).toBe("ordinary");
  expect(container.querySelector("output")?.textContent).toBe("Shared history");
});

it("sends only the new prompt through verified Plus after the built-in welcome", async () => {
  const profile: Bot = {...bot,threadId:"plus-first-send",defaultBot:{},messages:[
    {id:"hello", at:1, role:"bot", kind:"options", parentId:null, helperIntro:true, text:"Welcome"},
  ]};
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  const start = vi.fn(async (request: {accountId:string; streamId:string}) => request);
  vi.stubGlobal("ogb", {paidPlanChat:{
    status:async()=>({...desktopPeriod,ready:true,accountId:"buyer",remaining:100,models:["openrouter/auto"]}),
    start,prepare:async()=>({prepared:true}),onStream:()=>()=>{},cancel:async()=>true,
  }});
  flushSync(()=>root.render(createElement(Chat)));
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-plan-picker] button")?.textContent).toContain("Smart Auto"));
  const field = container.querySelector("textarea")!;
  flushSync(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Hello from my account");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  });
  flushSync(()=>field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(1));
  expect(start.mock.calls[0][0]).toMatchObject({accountId:"buyer",model:"openrouter/auto",text:"Hello from my account"});
  expect(start.mock.calls[0][0]).not.toHaveProperty("history");
  expect(fixture.dispatch.mock.calls.map(([action])=>action.type)).not.toContain("send");
});

it.each([true,false])("waits for provider discovery before choosing a new helper's source (connected=%s)",async connected=>{
  fixture.instancesLoaded=false;
  const profile:Bot={...bot,threadId:"delayed-source-"+connected,defaultBot:{},messages:[
    {id:"hello",at:1,role:"bot",kind:"options",parentId:null,helperIntro:true},
  ]};
  const prepare=vi.fn(async()=>({prepared:true})),start=vi.fn();
  vi.stubGlobal("ogb",{paidPlanChat:{
    status:async()=>({...desktopPeriod,ready:true,accountId:"new-owner",remaining:100,models:["openrouter/auto"]}),
    start,prepare,onStream:()=>()=>{},cancel:vi.fn(),
  }});
  function Chat(){
    const {transcript}=usePaidTranscript(profile);
    return createElement(Composer,{bot:profile,paidTranscript:transcript});
  }
  const picker=()=>container.querySelector("[data-paid-plan-picker] button")?.textContent;
  flushSync(()=>root.render(createElement(Chat)));
  await vi.waitFor(()=>expect(picker()).toContain("Startup AI Plan"));
  expect(prepare).not.toHaveBeenCalled();
  fixture.connected=connected;
  fixture.instancesLoaded=true;
  flushSync(()=>root.render(createElement(Chat)));
  await vi.waitFor(()=>expect(picker()).toContain(connected?"Startup AI Plan":"Smart Auto"));
  expect(prepare).toHaveBeenCalledTimes(connected?0:1);
  expect(start).not.toHaveBeenCalled();
});

it.each(["conversation", "older messages", "chosen provider", "personal default", "busy", "loading", "import"])("preserves the normal source for a helper with %s", async reason => {
  const threadId = "helper-" + reason;
  const profile: Bot = {...bot, threadId, defaultBot:{}, hasMore:reason==="older messages",
    messages:[{id:"hello", at:1, role:"bot", kind:"options", parentId:null, helperIntro:true}]};
  if (reason==="conversation") profile.messages.push({id:"reply",at:2,role:"user",kind:"text",text:"Earlier",parentId:"hello"});
  if (reason==="chosen provider") profile.tasks=[{threadId,title:"Own AI",createdAt:1,followsBotModel:false,
    modelSelection:{instanceId:ENGINE,model:"my-model"}}];
  if (reason==="personal default") {
    fixture.connected = true;
    profile.tasks=[{threadId,title:"My source",createdAt:1,followsBotModel:true,modelSelection:profile.modelSelection}];
  }
  if (reason==="busy") profile.busy = true;
  if (reason==="loading") profile.awaitingThreadSnapshot = true;
  if (reason==="import") changeDraftAttachmentPending(`bot:${profile.id}:${threadId}`,true);
  const prepare = vi.fn(async()=>({prepared:true})), start = vi.fn();
  const status = vi.fn(async()=>({...desktopPeriod,ready:true,accountId:"buyer",remaining:100,models:["openrouter/auto"]}));
  vi.stubGlobal("ogb", {paidPlanChat:{
    status,start,prepare,onStream:()=>()=>{},cancel:vi.fn(),
  }});
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  flushSync(()=>root.render(createElement(Chat)));
  if (reason==="loading") {
    await vi.waitFor(()=>expect(status).toHaveBeenCalled());
    expect(prepare).not.toHaveBeenCalled();
    profile.awaitingThreadSnapshot = false;
    profile.messages = [{id:"old",at:2,role:"user",kind:"text",text:"Earlier",parentId:null}];
    flushSync(()=>root.render(createElement(Chat)));
  }
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-plan-picker] button")?.textContent).toContain("Startup AI Plan"));
  if (reason==="import") changeDraftAttachmentPending(`bot:${profile.id}:${threadId}`,false);
  expect(prepare).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it.each(["atlas-thread", "new-chat-atlas", "limited-paid", "gapped-paid"])("shows a paid exchange in %s and never dispatches via the ordinary provider", async (threadId) => {
  const profile = {...bot,threadId};
  function Chat() {
    const {bot:shown,transcript} = usePaidTranscript(profile);
    return createElement("section", null,
      createElement("output", null, visibleMessages(shown).map(m=>m.text).join("|")),
      createElement(Composer, {bot:profile,paidTranscript:transcript}));
  }
  const model = "deepseek/deepseek-v4.1-flash-1214";
  const start = vi.fn(async (request: { accountId:string; streamId:string }) => request);
  const prepare = vi.fn(async () => ({prepared:true}));
  type Frame = {streamId:string; accountId:string; threadId:string; seq:number; type:string; delta?:string; model?:string; truncated?:boolean};
  let deliver: ((frame:Frame)=>void) | undefined;
  const paidPlanChat = {
    status: async () => ({...desktopPeriod, ready:true, accountId:"qa-buyer", remaining:85, models:[model, "openrouter/auto"]}),
    onStream: (callback: typeof deliver) => {deliver=callback;return ()=>{deliver=undefined}},
    start, prepare, cancel:async()=>true,
  };
  vi.stubGlobal("ogb", {paidPlanChat});
  restoreComposerDraft(`bot:${bot.id}:${threadId}`, {text:"My own provider",attachments:[]});
  flushSync(()=>root.render(createElement(Chat)));
  const trigger=() => container.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button");
  await vi.waitFor(()=>expect(trigger()).toBeTruthy());
  expect(trigger()?.textContent).not.toContain("Smart Auto");
  expect(container.querySelector("textarea")?.value).toBe("My own provider");
  click(trigger());
  const choice=Array.from(container.querySelectorAll<HTMLButtonElement>('[data-paid-plan-picker] [aria-pressed="false"]')).find(button => button.textContent?.includes("DeepSeek")) ?? null;
  expect(choice?.textContent).toContain("DeepSeek V4.1 Flash 1214");
  click(choice);
  expect(prepare).toHaveBeenCalledExactlyOnceWith(model);
  expect(start).not.toHaveBeenCalled();
  const area=container.querySelector("textarea")!;
  expect(area.value).toBe("");
  flushSync(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area,"Synthetic test");
    area.dispatchEvent(new Event("input",{bubbles:true}));
  });
  flushSync(()=>area.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(1));
  expect(start.mock.calls[0][0]).toMatchObject({accountId:"qa-buyer",model,threadId:threadId,text:"Synthetic test"});
  const frame = {accountId:"qa-buyer",threadId:threadId,streamId:start.mock.calls[0][0].streamId};
  if (threadId === "limited-paid" || threadId === "gapped-paid") {
    flushSync(()=>deliver!({...frame,type:"done",seq:threadId === "gapped-paid" ? 2 : 1,model,truncated:threadId === "limited-paid"}));
    expect(area.value).toBe("Synthetic test");
    expect(container.querySelector("output")!.textContent).toBe("");
    expect(start).toHaveBeenCalledTimes(1);
    return;
  }
  flushSync(()=>{
    deliver!({...frame,type:"delta",seq:1,delta:"OK"});
    deliver!({...frame,type:"done",seq:2,model});
  });
  const actions=fixture.dispatch.mock.calls.map(([action])=>action);
  expect(actions.filter(a=>a.type==="send")).toHaveLength(0);
  expect(actions.filter(a=>a.type==="messageAdded")).toHaveLength(0);
  expect(container.querySelector("output")!.textContent).toBe("Synthetic test|OK");
  expect(area.value).toBe("");
  click(trigger());
  click(container.querySelector("[data-paid-use-own]"));
  expect(area.value).toBe("My own provider");
  expect(container.querySelector("output")!.textContent).toBe("");
  expect(start).toHaveBeenCalledTimes(1);
});

it("keeps local files private to the paid draft and supports a files-only send without retrying", async () => {
  const profile = {...bot,threadId:"paid-files",fallback:[{instanceId:"backup",model:"backup-a"}]};
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  const getPathForFile = vi.fn(() => "/private/path");
  const status = vi.fn(async () => ({...desktopPeriod, ready:true, accountId:"qa-files", remaining:85,
    models:["openrouter/auto"], attachments:true}));
  const start = vi.fn(async (request: {accountId:string; streamId:string}) => request)
    .mockRejectedValueOnce(new Error("unclear outcome"));
  vi.stubGlobal("ogb",{getPathForFile, paidPlanChat:{status,start,prepare:async()=>({prepared:true}), onStream:()=>()=>{}, cancel:vi.fn()}});
  flushSync(()=>root.render(createElement(Chat)));
  const trigger = () => container.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button");
  await vi.waitFor(()=>expect(trigger()?.textContent).toContain("Smart Auto"));
  const area = () => container.querySelector("textarea")!;
  const file = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(file.accept).toContain(".txt");
  expect(file.accept).not.toContain("image/");
  click(container.querySelector('button[aria-label="'+t("composer.attachFiles")+'"]'));
  let resume!:()=>void;
  const waiting = new Promise<void>(resolve=>{resume=resolve;});
  status.mockImplementationOnce(async()=>{await waiting;return {...desktopPeriod, ready:true, accountId:"qa-files", remaining:85,models:["openrouter/auto"], attachments:true};});
  flushSync(()=>window.dispatchEvent(new Event("focus")));
  Object.defineProperty(file,"files",{configurable:true,value:[new File(["Hello world"],"memo.txt",{type:"text/plain"})]});
  flushSync(()=>file.dispatchEvent(new Event("change",{bubbles:true})));
  expect(container.textContent).not.toContain("memo.txt");
  resume();
  await vi.waitFor(()=>expect(container.textContent).toContain("memo.txt"),{timeout:5000});
  expect(getPathForFile).not.toHaveBeenCalled();
  click(trigger());
  expect(container.querySelector("[data-paid-use-own]")?.textContent).toContain("backup-a");
  click(container.querySelector("[data-paid-use-own]"));
  expect(container.textContent).not.toContain("memo.txt");
  click(trigger());
  click(container.querySelector('[data-paid-plan-picker] [aria-pressed="false"]'));
  expect(container.textContent).toContain("memo.txt");
  flushSync(()=>area().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(1));
  expect(start.mock.calls[0][0]).toMatchObject({text:t("chat.file.summary"), attachments:{documents:["memo.txt\nHello world"], images:[]}});
  await vi.waitFor(()=>expect(container.textContent).toContain("memo.txt"));
  expect(start).toHaveBeenCalledTimes(1);
  expect(fixture.dispatch.mock.calls.map(([action])=>action.type)).not.toContain("send");
});

it("only offers automatic switching to the verified source and never sends a turn on the switch",async()=>{
  fixture.connected = true;
  const profile = {...bot,id:"recovery-bot",threadId:"choose-source"};
  const start = vi.fn();
  const status = vi.fn(async()=>({...desktopPeriod,ready:true,accountId:"buyer",email:"buyer@example.test",
    remaining:0,exhausted:true,models:["openrouter/auto"]}));
  vi.stubGlobal("ogb",{paidPlanChat:{status,start,prepare:vi.fn(),onStream:()=>()=>{},cancel:vi.fn()}});
  const requests:string[] = [];
  vi.stubGlobal("fetch",async(url:string)=>{
    requests.push(String(url));
    return Response.json(String(url).includes("/api/instances") ? {instances:[subscribed]} : {automaticRecovery:{enabled:false}});
  });
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  flushSync(()=>root.render(createElement(Chat)));
  const trigger=()=>container.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button");
  await vi.waitFor(()=>expect(trigger()?.textContent).toContain("Smart Auto"));
  click(trigger());
  const opt = container.querySelector<HTMLInputElement>("[data-paid-recovery]");
  expect(opt?.checked).toBe(false);
  expect(opt?.parentElement?.textContent).toContain(t("settings.recovery.charges"));
  expect(requests.some(url=>url.includes("fresh=1"))).toBe(false);
  click(opt);
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-switched]")?.textContent).toContain("Sub · Claude"));
  expect(trigger()?.textContent).toContain("Startup AI Plan");
  expect(start).not.toHaveBeenCalled();
  expect(fixture.dispatch.mock.calls.map(([action])=>action.type)).not.toContain("send");
});

it("restores a rejected attachment for editing but keeps unconfirmed deliveries behind explicit retry", async () => {
  const profile = {...bot,threadId:"paid-size-rejection"};
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer,{bot:profile,paidTranscript:transcript});
  }
  type Request = {streamId:string; accountId:string; threadId:string; attachments?:{documents:string[]}};
  let deliver!: (frame:Request & {seq:number; type:string; delta?:string; reason?:string})=>void;
  const start = vi.fn(async (input:Request) => input);
  const status = async () => ({...desktopPeriod,ready:true,accountId:"size-owner",remaining:80,attachments:true,models:["openrouter/auto"]});
  vi.stubGlobal("ogb",{paidPlanChat:{status,start,cancel:vi.fn(),prepare:async()=>({prepared:true}),
    onStream:(fn:typeof deliver)=>{deliver=fn;return ()=>{};}}});
  flushSync(()=>root.render(createElement(Chat)));
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-plan-picker]")?.textContent).toContain("Smart Auto"));
  const file = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  click(container.querySelector('button[aria-label="'+t("composer.attachFiles")+'"]'));
  Object.defineProperty(file,"files",{configurable:true,value:[new File(["Original"],"large.txt")]});
  flushSync(()=>file.dispatchEvent(new Event("change",{bubbles:true})));
  await vi.waitFor(()=>expect(container.textContent).toContain("large.txt"));
  const area = () => container.querySelector("textarea")!;
  const enter = () => flushSync(()=>area().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  const retry = () => container.querySelector<HTMLButtonElement>("[data-paid-retry]");
  enter();
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(1));
  flushSync(()=>deliver({...start.mock.calls[0][0],type:"error",seq:1,reason:"too_large"}));
  await vi.waitFor(()=>expect(container.textContent).toContain(t("error.plain.tooLarge")));
  expect(container.textContent).toContain("large.txt");
  expect(retry()).toBeNull();
  enter();
  expect(start).toHaveBeenCalledTimes(1);
  flushSync(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area(),"Shorter");
    area().dispatchEvent(new Event("input",{bubbles:true}));
  });
  enter();
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(2));
  const second = start.mock.calls[1][0];
  expect(second.attachments?.documents).toEqual(["large.txt\nOriginal"]);
  flushSync(()=>{
    deliver({...second,type:"delta",seq:1,delta:"partial"});
    deliver({...second,type:"error",seq:2,reason:"too_large"});
  });
  await vi.waitFor(()=>expect(retry()?.disabled).toBe(false));
  enter();
  expect(start).toHaveBeenCalledTimes(2);
  click(retry());
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(3));
  flushSync(()=>deliver({...start.mock.calls[2][0],type:"error",seq:1,reason:"too_large"}));
  await vi.waitFor(()=>expect(retry()?.disabled).toBe(true));
  expect(container.textContent).toContain(t("error.plain.tooLarge"));
  enter();
  expect(start).toHaveBeenCalledTimes(3);
  expect(area().value).toBe("Shorter");
});

it("requires explicit retry after a file stream was interrupted by a thread switch", async () => {
  const id = "interrupted-files";
  type Request = {streamId:string; accountId:string; threadId:string; attachments?:{documents:string[]}};
  let deliver!: (frame:Request & {seq:number; type:string; delta:string})=>void;
  const start = vi.fn(async (input: Request) => input);
  const cancel = vi.fn(async()=>true);
  const status = async () => ({...desktopPeriod,ready:true,accountId:"retry-owner",remaining:50,attachments:true,
    models:["openrouter/auto","anthropic/fixture"],images:true,imageModels:["anthropic/fixture"]});
  vi.stubGlobal("ogb",{paidPlanChat:{status,start,cancel,prepare:async()=>({prepared:true}),
    onStream:(fn:typeof deliver)=>{deliver=fn;return ()=>{};}}});
  function Chat({threadId}:{threadId:string}) {
    const profile = {...bot,threadId};
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  const show = (threadId:string) => flushSync(()=>root.render(createElement(Chat,{threadId,key:threadId})));
  const enter = () => flushSync(()=>container.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  show(id);
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-plan-picker]")?.textContent).toContain("Smart Auto"));
  const file = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(file.accept).not.toContain("image/");
  click(container.querySelector("[data-paid-plan-picker] button"));
  click(container.querySelector('[data-paid-plan-picker] [aria-pressed="false"]'));
  expect(file.accept).toContain("image/jpeg");
  click(container.querySelector('button[aria-label="'+t("composer.attachFiles")+'"]'));
  Object.defineProperty(file,"files",{configurable:true,value:[new File(["Original"],"a.txt")]});
  flushSync(()=>file.dispatchEvent(new Event("change",{bubbles:true})));
  await vi.waitFor(()=>expect(container.textContent).toContain("a.txt"));
  enter();
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(1));
  const first = start.mock.calls[0][0];
  flushSync(()=>deliver({...first,type:"delta",seq:1,delta:"partly answered"}));
  show("other-thread");
  expect(cancel).toHaveBeenCalledWith(first.streamId);
  expect(container.querySelector("[data-paid-retry]")).toBeNull();
  show(id);
  await vi.waitFor(()=>expect(container.textContent).toContain("a.txt"));
  expect(container.textContent).toContain(t("browserMedia.unknown"));
  enter();
  expect(start).toHaveBeenCalledTimes(1);
  click(container.querySelector("[data-paid-retry]"));
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(2));
  expect(start.mock.calls[1][0].attachments?.documents).toEqual(["a.txt\nOriginal"]);
});

it("starts an empty paid chat for a new verified account without inheriting the old selection",async()=>{
  const profile = {...bot,threadId:"empty-paid-owner"};
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile,paidTranscript:transcript});
  }
  let notify!: () => void, accountId = "first";
  const prepare=vi.fn(async()=>({prepared:true})), start=vi.fn();
  vi.stubGlobal("ogb",{
    personalAccount:{onChange:(handler:()=>void)=>{notify=handler;return ()=>{};}},
    paidPlanChat:{status:async()=>({...desktopPeriod,ready:true,accountId,remaining:80,models:["openrouter/auto"]}),
      start,prepare,onStream:()=>()=>{},cancel:vi.fn()},
  });
  flushSync(()=>root.render(createElement(Chat)));
  const expectReady = () => vi.waitFor(() => {
    expect(prepare).toHaveBeenCalledWith("openrouter/auto");
    expect(container.querySelector("textarea")?.disabled).toBe(false);
    expect(container.querySelector("textarea")?.value).toBe("");
  });
  await expectReady();
  prepare.mockClear();
  accountId="second";
  flushSync(()=>notify());
  await expectReady();
  expect(start).not.toHaveBeenCalled();
});

it("keeps a paid prompt private to its owner and chat across account changes and remounts", async () => {
  const threadId = "paid-isolation";
  const profile = {...bot, threadId};
  function Chat() {
    const {transcript} = usePaidTranscript(profile);
    return createElement(Composer, {bot:profile, paidTranscript:transcript});
  }
  let accountId = "owner-A";
  let notify!: () => void;
  const status = vi.fn(async () => ({...desktopPeriod, ready:true, accountId, remaining:85, models:["openrouter/auto"]}));
  const start = vi.fn();
  vi.stubGlobal("ogb", {
    personalAccount:{onChange:(handler:()=>void) => { notify = handler; return () => {}; }},
    paidPlanChat:{status, start, prepare:async()=>({prepared:true}), onStream:()=>()=>{}, cancel:vi.fn()},
  });
  const renderChat = (key:string) => flushSync(() => root.render(createElement(Chat,{key})));
  const area = () => container.querySelector("textarea")!;
  const trigger = () => container.querySelector<HTMLButtonElement>("[data-paid-plan-picker] button")!;
  const enter = () => flushSync(() => area().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  renderChat("initial");
  await vi.waitFor(() => expect(trigger()?.textContent).toContain("Smart Auto"));
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area(),"private A");
    area().dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(area().value).toBe("private A");
  expect(getDraft(localStorage, `bot:${bot.id}:${threadId}`)).toBe("");
  status.mockRejectedValueOnce(new Error("offline"));
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(area().disabled).toBe(true));
  expect(area().value).toBe("");
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(area().value).toBe("private A"));
  accountId = "owner-B";
  flushSync(() => notify());
  await vi.waitFor(() => expect(area().disabled).toBe(true));
  expect(area().value).toBe("");
  click(trigger());
  const option = () => container.querySelector<HTMLButtonElement>('[data-paid-plan-picker] [aria-pressed="false"]');
  await vi.waitFor(() => expect(option()?.disabled).toBe(false));
  click(option());
  expect(area().disabled).toBe(false);
  expect(area().value).toBe("");
  enter();
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  accountId = "owner-A";
  status.mockImplementationOnce(async () => { await waiting; return {...desktopPeriod, ready:true, accountId, remaining:85, models:["openrouter/auto"]}; });
  renderChat("again");
  expect(area().disabled).toBe(true);
  expect(area().value).toBe("");
  enter();
  expect(start).not.toHaveBeenCalled();
  expect(fixture.dispatch.mock.calls.map(([action])=>action.type)).not.toContain("send");
  resume();
  await vi.waitFor(() => expect(area().value).toBe("private A"));
  expect(area().disabled).toBe(false);
  click(trigger());
  click(container.querySelector("[data-paid-use-own]"));
  renderChat("manual-source");
  await vi.waitFor(() => expect(trigger()?.textContent).toContain("Startup AI Plan"));
  expect(area().value).toBe("");
  click(trigger());
  click(option());
  expect(area().value).toBe("private A");
});

it.each([false,true])("keeps the next draft separate from an interrupted paid turn (discard=%s)",async discard=>{
  const profile = {...bot,threadId:"paid-next-draft-"+discard};
  function Chat(){
    const {transcript}=usePaidTranscript(profile);
    return createElement(Composer,{bot:profile,paidTranscript:transcript});
  }
  type Request={streamId:string;accountId:string;threadId:string;text:string;attachments?:{documents:string[]}};
  const start=vi.fn(async(input:Request)=>input);
  let deliver!:(frame:Request & {seq:number;type:string;delta?:string})=>void;
  const status=async()=>({...desktopPeriod,ready:true,accountId:"next-draft",remaining:80,attachments:true,models:["openrouter/auto"]});
  vi.stubGlobal("ogb",{paidPlanChat:{status,start,prepare:async()=>({prepared:true}),cancel:vi.fn(),
    onStream:(listener:typeof deliver)=>{deliver=listener;return ()=>{}}}});
  flushSync(()=>root.render(createElement(Chat)));
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-plan-picker]")?.textContent).toContain("Smart Auto"));
  const file=container.querySelector<HTMLInputElement>('input[type="file"]')!;
  click(container.querySelector('button[aria-label="'+t("composer.attachFiles")+'"]'));
  Object.defineProperty(file,"files",{configurable:true,value:[new File(["First only"],"a.txt")]});
  flushSync(()=>file.dispatchEvent(new Event("change",{bubbles:true})));
  await vi.waitFor(()=>expect(container.textContent).toContain("a.txt"));
  const area=()=>container.querySelector("textarea")!;
  const edit=(text:string)=>flushSync(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(area(),text);
    area().dispatchEvent(new Event("input",{bubbles:true}));
  });
  const enter=()=>flushSync(()=>area().dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true})));
  edit("Question A");
  enter();
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(1));
  edit("Next draft B");
  flushSync(()=>deliver({...start.mock.calls[0][0],type:"error",seq:1}));
  await vi.waitFor(()=>expect(container.querySelector("[data-paid-held]")?.textContent).toContain("Question A"));
  expect(area().value).toBe("Next draft B");
  expect(container.querySelector("[data-paid-retry]")).toBeNull();
  enter();
  expect(start).toHaveBeenCalledTimes(1);
  click(container.querySelector("[data-paid-held] button"));
  expect(area().value).toBe("Question A");
  expect(container.textContent).toContain("a.txt");
  expect(container.querySelector("[data-paid-held]")?.textContent).toContain("Next draft B");
  enter();
  expect(start).toHaveBeenCalledTimes(1);
  const retry=()=>container.querySelector<HTMLButtonElement>("[data-paid-retry]");
  await vi.waitFor(()=>expect(retry()?.disabled).toBe(false));
  if (discard) {
    const remove=()=>container.querySelector("[data-paid-discard]");
    const controls=()=>document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button');
    expect(remove()?.textContent).toContain(t("chat.draftBlock.title"));
    click(remove());
    expect(document.activeElement).toBe(controls()[0]);
    click(controls()[0]);
    expect(area().value).toBe("Question A");
    expect(container.textContent).toContain("a.txt");
    expect(retry()).not.toBeNull();
    click(remove());
    click(controls()[1]);
    expect(retry()).toBeNull();
    expect(area().value).toBe("");
    expect(container.textContent).not.toContain("a.txt");
    expect(container.querySelector("[data-paid-held]")?.textContent).toContain("Next draft B");
    enter();
    expect(start).toHaveBeenCalledTimes(1);
    edit("New question C");
    enter();
    await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(2));
    const fresh=start.mock.calls[1][0];
    expect(fresh.text).toBe("New question C");
    expect(fresh.attachments).toBeUndefined();
    flushSync(()=>{deliver({...fresh,type:"delta",seq:1,delta:"OK"});deliver({...fresh,type:"done",seq:2})});
    expect(area().value).toBe("Next draft B");
    return;
  }
  click(retry());
  await vi.waitFor(()=>expect(start).toHaveBeenCalledTimes(2));
  const sent=start.mock.calls[1][0];
  expect(sent.text).toBe("Question A");
  expect(sent.attachments?.documents).toEqual(["a.txt\nFirst only"]);
  flushSync(()=>{deliver({...sent,type:"delta",seq:1,delta:"OK"});deliver({...sent,type:"done",seq:2})});
  expect(area().value).toBe("Next draft B");
  expect(container.querySelector("[data-paid-held]")).toBeNull();
  expect(container.querySelector("[data-paid-retry]")).toBeNull();
  expect(container.textContent).not.toContain("a.txt");
});
