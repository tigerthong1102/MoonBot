// @vitest-environment happy-dom
import { mobileCatalog, renderMobilePage } from "../../apps/ai-pilot/mobile-catalog.mjs";
import html from "../../apps/ai-pilot/mobile.html?raw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

const saved = "970f6a6d-8f24-4331-8400-7d673278185a";
const el = id => document.getElementById(id);
const idle = () => vi.waitFor(() => expect(el("send").disabled).toBe(false));

function mountPage(language) {
  const catalog = mobileCatalog(language);
  document.documentElement.lang = catalog.locale;
  document.body.innerHTML = renderMobilePage(html, catalog).split("<body>")[1].split('<script type="module"')[0];
}

beforeEach(() => {
  vi.resetModules();
  mountPage("en");
  vi.stubGlobal("BroadcastChannel", undefined);
  // happy-dom lacks the browser's Option(text, value) constructor.
  vi.stubGlobal("Option", function Option(text, value) {
    const node = document.createElement("option");
    node.textContent = text;
    node.value = value;
    return node;
  });
});

it("restores a continuous page after another device adds more than a page of messages", async () => {
  const turn = n => ({id:crypto.randomUUID(), prompt:String(n), answer:"ok", state:"complete", created:n});
  const turns = Array.from({length:26}, (_,i)=>turn(i));
  const list = {account:"alice", threads:[{id:saved,title:"Synced",provider:"managed"}]};
  const cursor = n => ({created:n,id:turns[n].id});
  vi.stubGlobal("fetch", vi.fn(async (path, init) => {
    if (path === "/mobile/threads") return Response.json(list);
    if (path === "/mobile/sync") return Response.json({...list,revision:"new",turns:turns.slice(14),next:cursor(14)});
    const before = JSON.parse(init.body).before;
    const end = before?.created ?? 13, start = Math.max(0,end-12);
    return Response.json({turns:turns.slice(start,end),next:start ? cursor(start) : null});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(()=>expect(el("transcript").querySelector("[data-turn]")?.dataset.turn).toBe(turns[14].id));
  el("older").click(); await idle();
  el("older").click(); await idle();
  expect([...el("transcript").querySelectorAll("article.mine")].map(node=>node.dataset.turn)).toEqual(turns.map(t=>t.id));
  expect(el("older").hidden).toBe(true);
});

it("keeps each chat draft in its tab, syncs sent messages automatically and clears drafts on sign-out", async () => {
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async (path, init) => {
    calls.push({ path, body:init.body && JSON.parse(init.body) });
    if (path.endsWith("/threads")) return Response.json({ account:"fixture", threads:[{ id:saved, title:"Saved", provider:"managed" }] });
    if (path.endsWith("/history")) return Response.json({ turns:[], next:null });
    if (path.endsWith("/send")) return new Response('{"text":"Hi"}\n{"state":"complete"}\n');
    return Response.json({ ok:true });
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(el("threads").value, el("status").textContent).toBe(saved));
  await idle();
  el("prompt").value = "unsent reply";
  el("new").click();
  await idle();
  el("prompt").value = "unsent new chat";
  el("new").click();
  await idle();
  expect(el("prompt").value).toBe("unsent new chat");
  el("tools").open = true;
  el("threads").value = saved;
  el("threads").dispatchEvent(new Event("change"));
  await idle();
  expect(el("prompt").value).toBe("unsent reply");
  el("new").click();
  await idle();
  expect(el("prompt").value).toBe("unsent new chat");
  expect(el("consent")).toBeNull();
  el("compose").dispatchEvent(new SubmitEvent("submit", { cancelable:true, submitter:el("send") }));
  await idle();
  expect(calls.filter(c => c.path.endsWith("/send")).map(c => c.body.save)).toEqual([true]);
  el("tools").open = true;
  el("logout").click();
  await idle();
  expect(el("login").hidden).toBe(false);
  expect(el("prompt").value).toBe("");
});

it("completes the provider callback once when the saved conversation history needs a retry", async () => {
  window.history.replaceState(null, "", "/mobile/callback?code=fixture-code&state=fixture-state");
  const complete = vi.fn(() => Response.json({ ok:true }));
  const historyPage = vi.fn()
    .mockResolvedValueOnce(Response.json({ error:{ code:"account_unavailable" } }, { status:503 }))
    .mockImplementation(() => Response.json({ turns:[{ prompt:"saved prompt", answer:"restored answer", state:"complete" }], next:null }));
  vi.stubGlobal("fetch", async (path, init) => {
    if (path === "/mobile/threads") return Response.json({ account:"fixture", threads:[{ id:saved, title:"Saved", provider:"managed" }] });
    if (path === "/mobile/history") return historyPage();
    if (path === "/mobile/provider/complete") return complete(JSON.parse(init.body));
    throw Error("Unexpected route " + path);
  });

  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(historyPage).toHaveBeenCalledOnce());
  await idle();
  expect(location.pathname + location.search).toBe("/mobile");
  expect(el("retry").hidden).toBe(false);
  el("retry").click();
  await idle();
  expect(el("transcript").textContent).toContain("restored answer");
  expect(complete).toHaveBeenCalledExactlyOnceWith({ account:"fixture", code:"fixture-code", state:"fixture-state" });
});

it("shows the receiving machine and retains both the phone draft and its receipt on retry", async () => {
  const sends=[];
  let threadReads=0;
  vi.stubGlobal("fetch", async (path,init) => {
    if (path.endsWith("/threads")) {
      threadReads++;
      if (threadReads>1) throw Error("unexpected chat refresh while picking a desktop");
      return Response.json({account:"owner",threads:[],desktopHandoff:true});
    }
    if (path.endsWith("/send")) {
      const body=JSON.parse(init.body);sends.push(body);
      const desktop=body.target ? {state:"received"} : {state:"choose",devices:[{id:saved,name:"Desktop",code:"abcd1234"}]};
      return Response.json({desktop});
    }
    throw Error(path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();el("skill").value="desktop";el("prompt").value="Review my file";
  const submit=()=>el("compose").dispatchEvent(new Event("submit",{cancelable:true}));
  submit();await idle();
  expect(el("handoffTargets").textContent).toContain("abcd1234");
  el("skill").value="chat";el("handoffTargets").firstChild.click();await idle();
  expect(sends).toHaveLength(1);
  el("skill").value="desktop";submit();await idle();
  el("compose").requestSubmit=submit;
  el("handoffTargets").firstChild.click();await idle();
  expect(sends.at(-1).target).toBe(saved);
  expect(el("prompt").value).toBe("Review my file");
  expect(el("status").textContent).toContain("Draft opened");
  submit();await idle();
  expect(new Set(sends.map(one=>one.id)).size).toBe(1);
  expect(threadReads).toBe(1);
});

it("explains how to retry erasure when a chat request is running", async () => {
  const messages = mobileCatalog("en").messages;
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal("fetch", vi.fn(async path => {
    if (path === "/mobile/threads") return Response.json({account:"alice",threads:[],historyGeneration:0});
    if (path === "/mobile/history/erase") return Response.json({error:{code:"turn_in_progress"}},{status:409});
    return Response.json({turns:[],next:null});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  el("eraseHistory").click();
  await vi.waitFor(()=>expect(el("status").textContent).toBe(messages.turn_in_progress));
  expect(window.confirm).toHaveBeenCalledWith(messages.eraseHistoryConfirm);
});

it("refreshes a conflicting reminder list and requires another confirmation before removal", async () => {
  const removeRevisions = [];
  let revision = 1;
  const confirm = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm",confirm);
  vi.stubGlobal("fetch", vi.fn(async (path,init) => {
    if (path.endsWith("/threads")) return Response.json({account:"alice",threads:[]});
    if (path.endsWith("/reminders/remove")) {
      removeRevisions.push(JSON.parse(init.body).revision);
      if (removeRevisions.length === 1) { revision++; return Response.json({error:{code:"reminders_changed"}},{status:409}); }
      revision++; return Response.json({});
    }
    if (path.endsWith("/reminders")) return Response.json({revision,reminders:revision === 3 ? [] : [{id:saved,title:"My reminder",time:"08:00",timeZone:"UTC"}]});
    return Response.json({reminders:[],lines:[]});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js"); await idle();
  el("tools").open = el("reminderPanel").open = true;
  el("reminderPanel").dispatchEvent(new Event("toggle"));
  await vi.waitFor(()=>expect(el("reminderList").textContent).toContain("My reminder"));
  el("reminderList").querySelector("button").click(); await idle();
  expect(removeRevisions).toEqual([1]);
  expect(el("status").textContent).toBe(mobileCatalog("en").messages.reminders_changed);
  el("reminderList").querySelector("button").click(); await idle();
  expect(removeRevisions).toEqual([1]);
  el("reminderList").querySelector("button").click(); await idle();
  expect(removeRevisions).toEqual([1,2]);
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(el("reminderList").children.length).toBe(0);
  el("tools").open=false;
  el("tools").dispatchEvent(new Event("toggle"));
});

it("refreshes due receipts only while the reminder panel is visible and preserves its form and focus", async () => {
  const {installReminders} = await import("../../apps/ai-pilot/mobile-reminder-ui.js");
  vi.useFakeTimers();
  try {
    const t = key => mobileCatalog("en").messages[key];
    let due=false, reads=0;
    const api=async path => {
      if (path==="reminders") return Response.json({revision:1,reminders:[{id:saved,title:"Daily",time:"08:00",timeZone:"UTC"}]});
      reads++;
      return Response.json({reminders:due?[{title:"Daily",scheduledFor:1,recordedAt:2}]:[],lines:[]});
    };
    const clear=installReminders({el,t,api,action:fn=>fn(),owner:()=>"alice",locale:"en",status:()=>{}});
    el("tools").open=el("reminderPanel").open=true;
    el("reminderPanel").dispatchEvent(new Event("toggle"));
    await vi.advanceTimersByTimeAsync(1);
    const button=el("reminderList").querySelector("button");
    button.focus();
    el("reminderTitle").value="unsaved draft";
    due=true;
    await vi.advanceTimersByTimeAsync(15001);
    expect(el("todayList").textContent).toContain("Daily");
    expect(el("reminderTitle").value).toBe("unsaved draft");
    expect(document.activeElement).toBe(button);
    el("tools").open=false;
    el("tools").dispatchEvent(new Event("toggle"));
    const previous=reads;
    await vi.advanceTimersByTimeAsync(30001);
    expect(reads).toBe(previous);
    clear();
  } finally { vi.useRealTimers(); }
});

it("offers a desktop draft from a synced notice only after its receiver is chosen", async () => {
  const choices=[];
  let received=false;
  vi.stubGlobal("fetch",vi.fn(async(path,init)=>{
    if(path.endsWith("/threads")) return Response.json({account:"alice",transferFromHistory:true,threads:[{id:saved,title:"Saved",provider:"managed"}]});
    if(path.endsWith("/desktop-draft")) {
      const body=JSON.parse(init.body);
      expect(body.thread).toBe(saved);
      expect(body.source).toBe("turn-id");
      choices.push(body.selection);
      if(!body.selection) return Response.json({desktop:{state:"choose",devices:[{label:"Desk · abc123",selection:"fixture-proof"}]}});
      received=true;
      return Response.json({desktop:{state:"received"}});
    }
    return Response.json({turns:[{id:"turn-id",prompt:"Open Excel",answer:received?"Draft opened":"Needs a computer",state:"computer_needed",draftReceived:received}],next:null});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(()=>expect(document.querySelector("[data-transfer] button")?.textContent).toBe("Transfer draft to a computer"));
  await idle();
  const click=async text=>{
    const button=[...document.querySelectorAll("[data-transfer] button")].find(b=>b.textContent===text);
    expect(button).toBeTruthy();
    button.click();await idle();
  };
  expect(choices).toEqual([]);
  await click("Transfer draft to a computer");
  await click("Cancel");
  expect(choices).toEqual([undefined]);
  await click("Transfer draft to a computer");
  await click("Desk · abc123");
  expect(choices).toEqual([undefined,undefined,"fixture-proof"]);
  expect(el("transcript").textContent).toContain("Draft opened");
  expect(document.querySelector("[data-transfer]")).toBeNull();
});

it("waits for an explicit selection, saves only its offsets, opens the cited source and forgets it",async()=>{
  const id=crypto.randomUUID(),turn=crypto.randomUUID(),content="before 🌱 after";
  const item={id,thread:saved,turn,title:"Saved",part:"answer",quote:"🌱",start:7,end:9};
  const writes=[];
  let kept=false;
  vi.stubGlobal("fetch",async(path,init)=>{
    if (path.endsWith("/threads")) return Response.json({account:"alice",threads:[{id:saved,title:"Saved"}]});
    if (path.endsWith("/history")) return Response.json({turns:[{id:turn,prompt:"hello",answer:content,state:"complete"}]});
    if (path.endsWith("/prepare")) return Response.json({content,instance:"fixture",fingerprint:"hash",revision:0});
    if (path.endsWith("/save")) {kept=true;writes.push(JSON.parse(init.body));return Response.json({id,revision:1});}
    if (path.endsWith("/forget")) {kept=false;return Response.json({revision:2});}
    if (path.endsWith("/citation")) return Response.json({...item,content});
    if (path.endsWith("/list")) return Response.json({revision:kept?1:0,items:kept?[item]:[]});
    throw Error(path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  const select=[...el("transcript").querySelectorAll("button")].findLast(b=>b.textContent==="Select excerpt");
  select.click();await idle();
  el("excerptClose").click();
  expect(writes).toEqual([]);
  select.click();await idle();
  el("excerptContent").setSelectionRange(7,9);
  el("excerptConfirm").click();await idle();
  expect(writes).toEqual([{account:"alice",thread:saved,turn,part:"answer",instance:"fixture",fingerprint:"hash",revision:0,start:7,end:9,consent:"save-selected-excerpt"}]);
  el("excerptPanel").open=true;
  el("excerptPanel").dispatchEvent(new Event("toggle"));
  await idle();
  expect(el("excerptList").textContent).toContain("🌱");
  el("excerptList").querySelector("button").click();await idle();
  expect(el("excerptContent").value).toBe(content);
  expect(el("excerptContent").selectionStart).toBe(7);
  el("excerptClose").click();
  el("excerptList").querySelectorAll("button")[1].click();await idle();
  expect(kept).toBe(false);
});

it.each(["local","peer"])("clears visible saved excerpt text and citation after %s deletion",async actor=>{
  const id=crypto.randomUUID(),turn=crypto.randomUUID();
  const content="source text",item={id,thread:saved,turn,title:"Saved",part:"answer",quote:"source",start:0,end:6};
  let deleted=false;
  vi.stubGlobal("confirm",()=>true);
  vi.stubGlobal("fetch",async path=>{
    if (path.endsWith("/threads")) return Response.json({account:"alice",threads:deleted?[]:[{id:saved,title:"Saved"}]});
    if (path.endsWith("/history")) return Response.json({turns:[{id:turn,prompt:"hello",answer:content,state:"complete"}]});
    if (path.endsWith("/list")) return Response.json({items:deleted?[]:[item],revision:0});
    if (path.endsWith("/citation")) return Response.json({...item,content});
    if (path.endsWith("/delete")) {deleted=true;return Response.json({ok:true});}
    if (path.endsWith("/sync")) return Response.json({unchanged:true});
    throw Error(path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  el("tools").open=el("excerptPanel").open=true;
  el("excerptPanel").dispatchEvent(new Event("toggle"));
  await vi.waitFor(()=>expect(el("excerptList").innerText).toContain("source"));
  if(actor==="local") el("remove").click();
  else {
    el("excerptList").querySelector("button").click(); await idle();
    expect(el("excerptContent").value).toBe(content);
    deleted=true; window.dispatchEvent(new Event("focus"));
  }
  await vi.waitFor(()=>expect(el("excerptList").innerText).not.toContain("source"));
  expect(el("excerptContent").value).toBe("");
  expect(el("excerptDialog").open).toBe(false);
});

it("discards a delayed source preview after the page hides and returns",async()=>{
  const turn=crypto.randomUUID(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  vi.stubGlobal("fetch",async path=>{
    if (path.endsWith("/threads")) return Response.json({account:"alice",threads:[{id:saved,title:"Saved"}]});
    if (path.endsWith("/history")) return Response.json({turns:[{id:turn,prompt:"hello",answer:"fixture",state:"complete"}]});
    if (path.endsWith("/prepare")) {entered.resolve();await release.promise;return Response.json({content:"private source",instance:"test",fingerprint:"hash",revision:0});}
    if (path.endsWith("/sync")) return Response.json({unchanged:true});
    throw Error(path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  [...el("transcript").querySelectorAll("button")].find(b=>b.textContent==="Select excerpt").click();
  await entered.promise;
  Object.defineProperty(document,"hidden",{configurable:true,value:true});
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
  } finally {delete document.hidden;}
  document.dispatchEvent(new Event("visibilitychange"));
  release.resolve();
  await idle();
  expect(el("excerptDialog").open).toBe(false);
  expect(el("excerptContent").value).toBe("");
});

it("shows the managed schedule quote before sending consent, and allows cancellation",async()=>{
  vi.stubGlobal("crypto",(await import("node:crypto")).webcrypto);
  const store=new Map();
  vi.stubGlobal("localStorage",{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)});
  const enabled=[];
  vi.stubGlobal("fetch",vi.fn(async(path,init)=>{
    if(path==="/mobile/threads") return Response.json({account:"alice",threads:[]});
    if(path.endsWith("/ai-routines/list")) return Response.json({schedules:[],runs:[]});
    if(path.endsWith("/ai-routines/receipt")) {
      expect(JSON.parse(init.body).id).toBe(enabled[0].id);
      return Response.json({schedule:{id:enabled[0].id,model:"fixture-model",cap:30000}});
    }
    if(path.endsWith("/ai-routines/quote")) return Response.json({model:"fixture-model",totalMicros:enabled.length?30000:90000,perRunMicros:enabled.length?10000:30000});
    if(path.endsWith("/ai-routines/enable")) {enabled.push(JSON.parse(init.body));if(enabled.length===1) throw TypeError("lost response");return Response.json({});}
    return Response.json({});
  }));
  const confirm=vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm",confirm);
  try {
    await import("../../apps/ai-pilot/mobile-ui.js");await idle();
    el("tools").open=true;el("aiRoutinePanel").open=true;
    await new Promise(resolve=>setTimeout(resolve,25));
    el("aiPrompt").value="fixture prompt";el("aiTime").value="09:00";el("aiRuns").value="3";
    const submit=()=>el("aiRoutineForm").dispatchEvent(new Event("submit",{cancelable:true}));
    submit();await vi.waitFor(()=>expect(confirm).toHaveBeenCalled());await idle();
    expect(confirm.mock.calls[0][0]).toContain("fixture-model");
    expect(confirm.mock.calls[0][0]).toContain("$0.09");expect(enabled).toEqual([]);
    confirm.mockReturnValue(true);submit();await vi.waitFor(()=>expect(enabled).toHaveLength(1));
    await idle();expect(store.size).toBe(1);
    window.dispatchEvent(new Event("pagehide"));
    el("aiRoutinePanel").open=true;
    await new Promise(resolve=>setTimeout(resolve,25));
    el("aiPrompt").value="fixture prompt";el("aiTime").value="09:00";el("aiRuns").value="3";
    submit();await vi.waitFor(()=>expect(store.size).toBe(0));
    expect(enabled).toHaveLength(1);expect(confirm).toHaveBeenCalledTimes(2);
    expect(enabled[0]).toMatchObject({account:"alice",consent:"schedule-managed-ai",prompt:"fixture prompt",runs:3,totalMicros:90000});
  } finally {vi.unstubAllGlobals();}
});

it("shows exhausted runs and uncertain receipts without offering another stop",async()=>{
  const id=crypto.randomUUID();
  vi.stubGlobal("fetch",vi.fn(async path=>{
    if(path==="/mobile/threads") return Response.json({account:"alice",threads:[]});
    if(path.endsWith("/ai-routines/list")) return Response.json({schedules:[{id,prompt:"fixture",time:"09:00",timeZone:"UTC",model:"fixture",remaining:0,active:1,expires:Date.now()+86400000}],
      runs:[{routine:id,due:Date.now(),status:"unconfirmed",output:null}]});
    return Response.json({});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");await idle();
  el("tools").open=el("aiRoutinePanel").open=true;
  await el("aiRoutinePanel").ontoggle();
  await vi.waitFor(()=>expect(el("aiRoutineList").textContent).toContain("Outcome unconfirmed"));
  expect(el("aiRoutineList").textContent).toContain("Runs remaining 0");
  expect(el("aiRoutineList").querySelector("button")).toBeNull();
});

it("explains that stopping a managed schedule must be retried during another action",async()=>{
  const id=crypto.randomUUID(),entered=Promise.withResolvers(),release=Promise.withResolvers(),revocations=[];
  vi.stubGlobal("fetch",vi.fn(async(path,init)=>{
    if(path==="/mobile/threads") return Response.json({account:"alice",threads:[]});
    if(path.endsWith("/ai-routines/list")) return Response.json({schedules:[{id,prompt:"fixture",time:"09:00",timeZone:"UTC",model:"fixture",remaining:1,active:1,version:1,expires:Date.now()+86400000}],runs:[]});
    if(path.endsWith("/logout")) {entered.resolve();await release.promise;return Response.json({error:{code:"fixture"}},{status:503});}
    if(path.endsWith("/ai-routines/revoke")) {revocations.push(JSON.parse(init.body));return Response.json({});}
    return Response.json({});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");await idle();
  el("tools").open=el("aiRoutinePanel").open=true;
  el("aiRoutinePanel").ontoggle();
  await vi.waitFor(()=>expect(el("aiRoutineList").querySelector("button")).not.toBeNull());
  el("logout").click();await entered.promise;
  el("aiRoutineList").querySelector("button").click();
  expect(revocations).toHaveLength(0);
  expect(el("announcement").textContent).toContain("Wait for it to finish, then try again");
  release.resolve();await idle();
  el("aiRoutineList").querySelector("button").click();
  await vi.waitFor(()=>expect(revocations).toHaveLength(1));
  await idle();
  expect(revocations[0]).toMatchObject({account:"alice",id,version:1});
});


it("does not misreport a schedule stop while its own request is pending",async()=>{
  const id=crypto.randomUUID(),entered=Promise.withResolvers(),release=Promise.withResolvers();
  let count=0, active=true;
  vi.stubGlobal("fetch",vi.fn(async(path)=>{
    if(path==="/mobile/threads") return Response.json({account:"alice",threads:[]});
    if(path.endsWith("/ai-routines/list")) return Response.json({schedules:[{id,prompt:"fixture",time:"09:00",timeZone:"UTC",model:"fixture",remaining:1,active:Number(active),version:1,expires:Date.now()+86400000}],runs:[]});
    if(path.endsWith("/ai-routines/revoke")) {count++;entered.resolve();await release.promise;active=false;return Response.json({});}
    return Response.json({});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");await idle();
  el("tools").open=el("aiRoutinePanel").open=true;
  el("aiRoutinePanel").ontoggle();
  await vi.waitFor(()=>expect(el("aiRoutineList").querySelector("button")).not.toBeNull());
  const stop=el("aiRoutineList").querySelector("button");
  stop.click();await entered.promise;
  expect(stop.disabled).toBe(true);
  el("aiRoutinePanel").open=false;el("aiRoutinePanel").ontoggle();
  el("aiRoutinePanel").open=true;el("aiRoutinePanel").ontoggle();
  await vi.waitFor(()=>expect(el("aiRoutineList").querySelector("button")).not.toBeNull());
  const refreshed=el("aiRoutineList").querySelector("button");
  expect(refreshed.disabled).toBe(true);
  refreshed.click();
  expect(count).toBe(1);
  expect(el("announcement").textContent).not.toContain("try again");
  release.resolve();await idle();
  expect(el("aiRoutineList").querySelector("button")).toBeNull();
});

it("keeps cancellation local and recovers a lost deletion response by private receipt",async()=>{
 const receipt="x".repeat(43), calls=[];
 vi.stubGlobal("fetch",vi.fn(async(path,init)=>{
   if(path.endsWith("/threads")) return Response.json({account:"alice",threads:[],accountDeletionReview:true});
   if(path.includes("account-deletion")) {
     calls.push(path);
     if(path.endsWith("/start")) return Response.json({receipt});
     if(path.endsWith("/confirm")) throw TypeError("lost response");
     expect(JSON.parse(init.body).receipt).toBe(receipt);
     return Response.json({state:"external_review_required",id:"private-reference"});
   }
   return Response.json({});
 }));
 await import("../../apps/ai-pilot/mobile-ui.js");
 await vi.waitFor(()=>expect(el("deletionPanel").hidden).toBe(false));
 const start=async()=>{
   el("deletionPanel").open=true;
   el("deletionStart").click();
   await vi.waitFor(()=>expect(el("deletionToken").value).toBe(receipt));
 };
 await start();
 el("deletionCancel").click();
 expect(el("deletionToken").value).toBe("");
 expect(calls).toHaveLength(1);
 await start();
 el("deletionOtp").value="12345678";
 el("receiptSave").click();
 expect(el("deletionToken").value).toBe("");
 el("receiptRepeat").value="y".repeat(43);
 el("deletionForm").requestSubmit();
 expect(calls).toHaveLength(2);
 el("receiptRepeat").value=receipt;
 el("deletionForm").requestSubmit();
 await vi.waitFor(()=>expect(el("receiptResult").textContent).toContain("private-reference"));
 el("deletionPanel").dispatchEvent(new Event("toggle"));
 expect(el("receiptResult").textContent).toContain("private-reference");
 expect(el("chat").hidden).toBe(true);
 expect(calls.filter(x=>x.endsWith("/confirm"))).toHaveLength(1);
});

it("checks a saved receipt on a fresh signed-out page without putting the key in the URL",async()=>{
 const receipt="r".repeat(43);
 el("receiptPanel").hidden=false;
 vi.stubGlobal("fetch",vi.fn(async(path,init)=>{
   expect(path).not.toContain(receipt);
   if(path.endsWith("/receipt")){
     expect(JSON.parse(init.body).receipt).toBe(receipt);
     return Response.json({state:"external_review_required",id:"persisted-reference"});
   }
   return Response.json({error:{code:"signed_out"}},{status:401});
 }));
 await import("../../apps/ai-pilot/mobile-ui.js");
 await vi.waitFor(()=>expect(el("login").hidden).toBe(false));
 el("receiptLookup").value=receipt;
 el("receiptCheck").click();
 await vi.waitFor(()=>expect(el("receiptResult").textContent).toContain("persisted-reference"));
 expect(el("receiptLookup").value).toBe("");
});

it("explains a pending personal charge without retrying closure or displaying private details",async()=>{
 const receipt="r".repeat(43), calls=[];
 vi.stubGlobal("fetch",vi.fn(async path=>{
   if(path.endsWith("/threads")) return Response.json({account:"alice",threads:[],accountDeletionReview:true});
   if(path.includes("account-deletion")) {
     calls.push(path);
     if(path.endsWith("/start")) return Response.json({receipt});
     return Response.json({error:{code:"deletion_usage_pending",message:"private billing details"}},{status:409});
   }
   return Response.json({});
 }));
 await import("../../apps/ai-pilot/mobile-ui.js");
 await vi.waitFor(()=>expect(el("deletionPanel").hidden).toBe(false));
 el("deletionPanel").open=true;
 el("deletionStart").click();
 await vi.waitFor(()=>expect(el("deletionToken").value).toBe(receipt));
 el("receiptSave").click();
 el("receiptRepeat").value=receipt;
 el("deletionOtp").value="12345678";
 el("deletionForm").requestSubmit();
 await vi.waitFor(()=>expect(el("announcement").textContent).toBe(mobileCatalog("en").messages.deletion_usage_pending));
 expect(el("announcement").textContent).not.toContain("private billing details");
 expect(el("deletionForm").hidden).toBe(true);
 expect(el("deletionOtp").value).toBe("");
 expect(el("receiptRepeat").value).toBe("");
 expect(el("chat").hidden).toBe(false);
 expect(calls).toHaveLength(2);
});

it.each([
  ["en","may continue and incur charges","cannot recall drafts or other copies"],
  ["vi","có thể tiếp tục và phát sinh phí","không thể thu hồi bản nháp hoặc bản sao"],
  ["pt-BR","podem continuar e gerar cobranças","não pode recuperar nem apagar rascunhos"],
])("warns about ongoing work, charges and transferred copies before confirmation in %s",async(language,work,copies)=>{
  mountPage(language);
  const requests=[];
  vi.stubGlobal("fetch",vi.fn(async path=>{
    if(path.endsWith("/threads")) return Response.json({account:"alice",threads:[],accountDeletionReview:true});
    if(path.includes("account-deletion")) requests.push(path);
    return Response.json({receipt:"x".repeat(43)});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(()=>expect(el("deletionPanel").hidden).toBe(false));
  el("deletionPanel").open=true;
  el("deletionStart").click();
  await vi.waitFor(()=>expect(el("deletionToken").value).toHaveLength(43));
  el("receiptSave").click();
  const confirm=el("deletionForm").querySelector('[data-t="deletionConfirm"]');
  const warning=el(confirm.getAttribute("aria-describedby"));
  expect(el("deletionOtp").getAttribute("aria-describedby")?.split(/\s+/)).toContain(warning.id);
  expect(warning.textContent).toContain(work);
  expect(warning.textContent).toContain(copies);
  expect(warning.closest("[hidden]")).toBeNull();
  expect(warning.nextElementSibling).toBe(confirm);
  expect(requests).toEqual(["/mobile/account-deletion/start"]);
});
