// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { mobileCatalog, renderMobilePage } from "../../apps/ai-pilot/mobile-catalog.mjs";
import { agentBatchCommand, agentBatchKey } from "../../apps/ai-pilot/mobile-agent-batch.js";
import html from "../../apps/ai-pilot/mobile.html?raw";

const el = id => document.getElementById(id);
const idle = () => vi.waitFor(() => expect(el("send").disabled).toBe(false));
const ken = crypto.randomUUID(), other = crypto.randomUUID();
const command = "tạo cho tôi 100 AI Agent /bot với icon chó hết";
const submit = () => el("compose").dispatchEvent(new Event("submit",{cancelable:true}));
const dictionary = mobileCatalog("vi").agentAnimals;

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  localStorage.clear();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("recognizes only whole, unambiguous Vietnamese and English requests", () => {
  for (const text of [command, "tạo 100 bot hình chó", "tao 100 bot icon cun", "Create 100 AI agents with dog icons",
    "Ken, hãy tạo cho mình 100 AI agents/bots với biểu tượng con chó tất cả!", "Ken: please create for me 100 bots all with a puppy avatar."])
    expect(agentBatchCommand(text,dictionary),text).toEqual({count:100,mascotBody:"animal-dog",appearance:"🐶 Chó"});
  expect(agentBatchCommand("create 2 bots",dictionary)).toEqual({count:2,appearance:"🔀"});
  expect(agentBatchCommand("create 7 bots with cat mascots",dictionary)).toMatchObject({count:7,mascotBody:"animal-cat"});
  for (const text of ["create 1 bot","create 101 bots","create 3.5 bots","create 10 bots?","create 08 bots",
    "create 3 bots\nwith dog icons","tạo 10 bot hình tý","create 3 bots with dog and cat icons","create 3 bots "+ "x".repeat(256)])
    expect(agentBatchCommand(text,dictionary),text).toBe(false);
  for (const text of ['"create 100 bots"',"> create 100 bots","Can you create 100 bots?", "What does “tạo 100 bot” mean?"])
    expect(agentBatchCommand(text,dictionary),text).toBeUndefined();
});

async function open({first=false,chief=true}={}) {
  vi.resetModules();
  document.documentElement.lang = "vi";
  document.body.innerHTML = renderMobilePage(html,mobileCatalog("vi")).split("<body>")[1].split('<script type="module"')[0];
  vi.stubGlobal("BroadcastChannel",undefined);
  const queues = new Map();
  const request = vi.fn((key,work) => {
    const next = (queues.get(key) ?? Promise.resolve()).then(work);
    queues.set(key,next.catch(()=>{}));
    return next;
  });
  vi.stubGlobal("navigator",Object.create(navigator,{locks:{value:{request}},onLine:{value:true}}));
  vi.stubGlobal("Option",function Option(text,value) {
    const option = document.createElement("option");
    option.textContent = text;
    option.value = value;
    return option;
  });
  const confirm = vi.fn(()=>true);
  vi.stubGlobal("confirm",confirm);
  let created = false;
  const batch = vi.fn(body=>{
    created = true;
    return Response.json({requestId:body.requestId,createdCount:body.count});
  });
  const unexpected = vi.fn();
  vi.stubGlobal("fetch",async (path,init)=>{
    if (path==="/mobile/threads") {
      const empty = first && !created;
      return Response.json({account:"alice",historyGeneration:3,agentBatch:{first:empty,threads:empty ? [] : [ken]},
        provider:{enabled:true,connected:true},threads:empty ? [] : [
          {id:chief ? ken : other,title:"Ken",provider:first ? "managed" : "openrouter"},
          ...(created ? [{id:other,title:"Agent 1",provider:"managed"}] : []),
        ]});
    }
    if (path==="/mobile/provider/models") return Response.json({account:"alice",provider:"openrouter",payer:"personal",models:[]});
    if (path==="/mobile/history") return Response.json({turns:[]});
    if (path==="/mobile/agent-batch") return batch(JSON.parse(init.body));
    unexpected(path);
    throw Error("Unexpected route");
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(()=>expect(el("chat").hidden).toBe(false));
  await idle();
  el("prompt").value = command;
  return {confirm,batch,unexpected,request};
}

it("shares one reservation across two overlapping Ken confirmations and locks receipt cleanup", async () => {
  await open();
  const otherTab = el("compose").onsubmit;
  const {batch,request,confirm} = await open();
  const key = await agentBatchKey("alice",3,agentBatchCommand(command,dictionary));
  const replies = [];
  batch.mockImplementation(body => {
    const response = Promise.withResolvers();
    replies.push(() => response.resolve(Response.json({requestId:body.requestId,createdCount:body.count})));
    return response.promise;
  });
  otherTab(new Event("submit",{cancelable:true}));
  submit();
  await vi.waitFor(()=>expect(batch).toHaveBeenCalledTimes(2));
  const id = batch.mock.calls[0][0].requestId;
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.map(([name])=>name)).toEqual([key,key]);
  expect(batch.mock.calls[1][0].requestId).toBe(id);
  expect(localStorage.getItem(key)).toBe(id);
  replies[1]();
  await vi.waitFor(()=>expect(localStorage.getItem(key)).toBeNull());
  const fresh = crypto.randomUUID();
  localStorage.setItem(key,fresh);
  replies[0]();
  await vi.waitFor(()=>expect(request).toHaveBeenCalledTimes(4));
  expect(localStorage.getItem(key)).toBe(fresh);
});

it("keeps the command private and editable when cross-tab locking is unavailable", async () => {
  const {batch,unexpected} = await open();
  vi.stubGlobal("navigator",{onLine:true});
  submit();
  await idle();
  expect(batch).not.toHaveBeenCalled();
  expect(unexpected).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  expect(el("prompt").value).toBe(command);
});

it("asks for confirmation before any provider quote, keeps a cancelled draft and refreshes Ken's roster", async () => {
  const {confirm,batch,unexpected} = await open();
  expect(el("provider").value).toBe("openrouter");
  confirm.mockReturnValueOnce(false);
  submit();
  await idle();
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Tạo 100 bot.*🐶 Chó/));
  expect(el("prompt").value).toBe(command);
  expect(batch).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  submit();
  await idle();
  expect(batch).toHaveBeenCalledExactlyOnceWith({account:"alice",historyGeneration:3,thread:ken,count:100,mascotBody:"animal-dog",requestId:expect.any(String)});
  expect(el("prompt").value).toBe("");
  expect(el("threads").textContent).toContain("Agent 1");
  expect(el("status").textContent).toContain("100 bot");
  expect(unexpected).not.toHaveBeenCalled();
});

it("keeps an uncertain request scoped to account and history until receiving the exact receipt", async () => {
  const {batch,unexpected} = await open({first:true});
  batch.mockRejectedValueOnce(TypeError("lost response")).mockImplementationOnce(body=>Response.json({requestId:body.requestId,createdCount:99}));
  for (let attempt=0;attempt<2;attempt++) {
    submit();
    await idle();
    expect(el("prompt").value).toBe(command);
    expect(localStorage.length).toBe(1);
  }
  const payload = batch.mock.calls[0][0];
  expect(payload.thread).toBeNull();
  expect(localStorage.getItem(await agentBatchKey("alice",3,payload))).toBe(payload.requestId);
  expect(localStorage.getItem(await agentBatchKey("bob",3,payload))).toBeNull();
  expect(localStorage.getItem(await agentBatchKey("alice",4,payload))).toBeNull();
  submit();
  await idle();
  expect(batch.mock.calls.map(([body])=>body)).toEqual([payload,payload,payload]);
  expect(localStorage.length).toBe(0);
  expect(el("threads").value).toBe(ken);
  expect(unexpected).not.toHaveBeenCalled();
});

it("retains a newer edit during creation and never routes an invalid command to AI", async () => {
  const {batch,unexpected,confirm} = await open();
  el("prompt").value = "tạo 101 bot hình chó";
  submit();
  await idle();
  expect(confirm).not.toHaveBeenCalled();
  expect(el("prompt").value).toContain("101");
  const waiting = Promise.withResolvers();
  el("prompt").value = command;
  batch.mockReturnValueOnce(waiting.promise);
  submit();
  await vi.waitFor(()=>expect(batch).toHaveBeenCalledTimes(1));
  el("prompt").value = "next";
  waiting.resolve(Response.json({createdCount:100,requestId:batch.mock.calls[0][0].requestId}));
  await idle();
  expect(el("prompt").value).toBe("next");
  expect(unexpected).not.toHaveBeenCalled();
});

it("reuses the original UUID if another tab receives its receipt while confirmation is open", async () => {
  const {batch,confirm,unexpected} = await open();
  const key = await agentBatchKey("alice",3,agentBatchCommand(command,dictionary));
  const requestId = crypto.randomUUID();
  localStorage.setItem(key,requestId);
  confirm.mockImplementationOnce(()=>{ localStorage.removeItem(key); return true; });
  submit();
  await idle();
  expect(batch.mock.calls[0][0].requestId).toBe(requestId);
  expect(localStorage.getItem(key)).toBeNull();
  expect(unexpected).not.toHaveBeenCalled();
});

it("does not treat an agent named Ken as chief", async () => {
  const {batch,unexpected,confirm} = await open({chief:false});
  submit();
  await idle();
  expect(confirm).not.toHaveBeenCalled();
  expect(batch).not.toHaveBeenCalled();
  expect(unexpected).not.toHaveBeenCalled();
  expect(el("prompt").value).toBe(command);
});
