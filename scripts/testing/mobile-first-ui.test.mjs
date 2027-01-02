// @vitest-environment happy-dom
import { mobileCatalog, renderMobilePage } from "../../apps/ai-pilot/mobile-catalog.mjs";
import html from "../../apps/ai-pilot/mobile.html?raw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

const saved = "970f6a6d-8f24-4331-8400-7d673278185a";
const el = id => document.getElementById(id);
const idle = () => vi.waitFor(() => expect(el("send").disabled).toBe(false));

it("preserves the copy action name and restores the icon after repeated successes", async () => {
  const {compactAction} = await import("../../apps/ai-pilot/commercial/compact-action.js");
  vi.useFakeTimers();
  try {
    const button = document.createElement("button");
    const copied = compactAction(button, "copy", "Sao chép");
    const shape = () => button.querySelector("svg[aria-hidden=true] path").getAttribute("d");
    const original = shape();
    expect(button.textContent).toBe("");
    expect(button.title).toBe("Sao chép");
    copied();
    const feedback = shape();
    expect(feedback).not.toBe(original);
    vi.advanceTimersByTime(1000);
    copied();
    vi.advanceTimersByTime(1000);
    expect(shape()).toBe(feedback);
    expect(button.getAttribute("aria-label")).toBe("Sao chép");
    vi.advanceTimersByTime(500);
    expect(shape()).toBe(original);
  } finally {
    vi.useRealTimers();
  }
});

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

it("identifies standalone history before asking to erase it in each app language", () => {
  const { messages, languageNames } = mobileCatalog("en");
  expect(messages.eraseHistory).toBe("Erase standalone chat history");
  expect(messages.eraseHistoryConfirm).toContain("Inbox messages, wallet records, or backups");
  for (const language of Object.keys(languageNames)) {
    if (language === "en") continue;
    const localized = mobileCatalog(language).messages;
    for (const key of ["eraseHistory", "eraseHistoryConfirm"]) {
      expect(localized[key]?.trim(), language).toBeTruthy();
      expect(localized[key], language).not.toBe(messages[key]);
    }
  }
});

it("shows translated account actions on the phone", () => {
  const { messages } = mobileCatalog("vi");
  expect(messages.deviceLogin).toBe("Đăng ký hoặc đăng nhập");
  expect(messages.accountSecurity).toBe("Bảo mật tài khoản");
  for (const key of ["legacyCode", "deviceExpired", "devicePending", "deviceMatch", "browserOpen"]) {
    expect(messages[key]).toBeTruthy();
    expect(messages[key]).not.toBe(mobileCatalog("en").messages[key]);
  }
});

it.each([200,429])("allows typing before delivery but waits to verify, HTTP %s", async status => {
  const delivery = Promise.withResolvers();
  const fetch = vi.fn(async path => path.endsWith("/code") ? delivery.promise :
    Response.json({error:{code:"signed_out"}}, {status:401}));
  vi.stubGlobal("fetch", fetch);
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  el("email").value = "alice@example.test";
  el("login").requestSubmit(el("legacyCode"));
  expect(el("codeBox").hidden).toBe(false);
  expect(document.activeElement).toBe(el("otp"));
  expect(el("otp").disabled || el("otp").readOnly).toBe(false);
  el("otp").value = "01234567";
  el("otp").dispatchEvent(new Event("input"));
  expect(el("loginButton").disabled).toBe(true);
  el("login").requestSubmit();
  delivery.resolve(Response.json(status === 200 ? {} : {error:{code:"limited"}}, {status}));
  await idle();
  expect(fetch.mock.calls.filter(([path]) => path.endsWith("/code"))).toHaveLength(1);
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/login"))).toBe(false);
  expect(el("email").value).toBe("alice@example.test");
  expect(el("codeBox").hidden).toBe(status !== 200);
  expect(el("otp").value).toBe(status === 200 ? "01234567" : "");
  expect(el("loginButton").disabled).toBe(false);
});

it("enables email sign-in only for a complete code and resets on change email", async () => {
  vi.stubGlobal("fetch", vi.fn(async path => path.endsWith("/code")
    ? Response.json({}) : Response.json({error:{code:"signed_out"}}, {status:401})));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(el("login").hidden).toBe(false));
  el("email").value = "alice@example.test";
  el("login").requestSubmit(el("legacyCode"));
  expect(el("otp").required).toBe(true);
  await idle();
  expect(el("loginButton").disabled).toBe(true);
  for (const [value, ready] of [["1234567",false], ["12345678",true], ["1234567x",false], ["٠١٢٣٤٥٦٧",true], ["",false]]) {
    el("otp").value = value;
    el("otp").dispatchEvent(new Event("input"));
    expect(el("loginButton").disabled).toBe(!ready);
  }
  el("changeEmail").click();
  expect(el("loginButton").disabled).toBe(false);
});

it.each(["timeout","offline","rejected"])("keeps email verification manual after a %s during delivery", async outcome => {
  const delivery = Promise.withResolvers();
  const login = vi.fn();
  const request = vi.fn(() => delivery.promise);
  vi.stubGlobal("fetch", async (path, init) => {
    if (path === "/mobile/code") return request(init.signal);
    if (path === "/mobile/login") login(JSON.parse(init.body));
    return Response.json({error:{code:"signed_out"}}, {status:401});
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  vi.useFakeTimers();
  try {
    const email = "alice@example.test";
    el("email").value = email;
    el("login").requestSubmit(el("legacyCode"));
    el("otp").value = "01234567";
    el("otp").dispatchEvent(new Event("input"));
    expect(el("loginButton").disabled).toBe(true);
    if (outcome === "offline") delivery.reject(new TypeError("offline"));
    if (outcome === "rejected") delivery.resolve({ok:false,status:429,json:()=>new Promise(()=>{})});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request).toHaveBeenCalledOnce();
    expect(login).not.toHaveBeenCalled();
    expect(el("loginButton").disabled).toBe(false);
    expect(el("email").value).toBe(email);
    if (outcome === "rejected") {
      expect(el("codeBox").hidden).toBe(true);
      expect(el("otp").value).toBe("");
      return;
    }
    expect(el("codeBox").hidden).toBe(false);
    expect(el("otp").value).toBe("01234567");
    expect(el("status").textContent).toContain(mobileCatalog("en").messages.aiState_unconfirmed);
    el("login").requestSubmit();
    await vi.advanceTimersByTimeAsync(0);
    expect(login).toHaveBeenCalledExactlyOnceWith({email,otp:"01234567"});
    const status = el("status").textContent;
    delivery.resolve(Response.json({}));
    await vi.advanceTimersByTimeAsync(0);
    expect(el("status").textContent).toBe(status);
    expect(request).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("can change email while delivery is pending and ignores a late failure for the first address", async () => {
  const first = Promise.withResolvers();
  const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", async (path, init) => path === "/mobile/code"
    ? send(JSON.parse(init.body),init.signal) : Response.json({error:{code:"signed_out"}}, {status:401}));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await idle();
  el("email").value = "first@example.test";
  el("login").requestSubmit(el("legacyCode"));
  el("otp").value = "11111111";
  expect(el("changeEmail").disabled).toBe(false);
  el("changeEmail").click();
  await idle();
  expect(send.mock.calls[0][1].aborted).toBe(true);
  expect(el("otp").value).toBe("");
  el("email").value = "second@example.test";
  el("login").requestSubmit(el("legacyCode"));
  await idle();
  el("otp").value = "22222222";
  el("otp").dispatchEvent(new Event("input"));
  first.resolve(Response.json({error:{code:"signed_out"}}, {status:401}));
  await new Promise(resolve => setTimeout(resolve,0));
  expect(send.mock.calls.map(([body])=>body.email)).toEqual(["first@example.test","second@example.test"]);
  expect(el("email").value).toBe("second@example.test");
  expect(el("otp").value).toBe("22222222");
  expect(el("loginButton").disabled).toBe(false);
  expect(el("status").textContent).toBe(mobileCatalog("en").messages.delivered);
});

it("keeps the polling secret out of browser links and requires device approval", async () => {
  const issuer = "https://account.example.test", secret = "a".repeat(64), code = "12AB34CD56";
  const email = "alice@example.test";
  let pollStatus = 202;
  vi.stubGlobal("fetch", vi.fn(async (path, init) => {
    if (path.endsWith("/device/start")) {
      expect(JSON.parse(init.body)).toEqual({ email });
      return Response.json({ issuer, secret, code });
    }
    if (path.endsWith("/device/poll")) {
      expect(JSON.parse(init.body)).toEqual({ email, secret, code });
      return Response.json({pending:true}, {status:pollStatus});
    }
    return Response.json({error:{code:"signed_out"}}, {status:401});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(el("login").hidden).toBe(false));
  el("email").value = email;
  el("login").requestSubmit();
  await vi.waitFor(() => expect(el("browserOpen").href).toBe(issuer + "/account#code=" + code));
  expect(document.body.innerHTML).not.toContain(secret);
  el("login").requestSubmit();
  await vi.waitFor(() => expect(el("status").textContent).toBe("Approve the device in your browser, then return here and select “Sign in” again."));
  expect(el("chat").hidden).toBe(true);
  pollStatus = 503;
  el("login").requestSubmit();
  await vi.waitFor(() => expect(el("loginButton").disabled).toBe(false));
  expect(el("browserOpen").href).toBe(issuer + "/account#code=" + code);
  pollStatus = 401;
  el("login").requestSubmit();
  await vi.waitFor(() => expect(el("status").textContent).toBe("This device code is no longer valid. Start sign-in again."));
  expect(el("browserOpen").hasAttribute("href")).toBe(false);
  expect(el("deviceCode").textContent).toBe("");
  expect(el("email").value).toBe(email);
  expect(el("email").readOnly).toBe(false);
});

it("acknowledges only visible completed replies, including streamed answers, after rendering", async () => {
  const turns = ["complete","limited","running","complete"].map(state=>({
    id:crypto.randomUUID(),prompt:"Question",answer:"Reply",state,
  }));
  turns[3].answer = "Zalo Bot demo";
  const scope = {account:"alice",historyGeneration:3};
  const frames = new Map(), reads = [];
  let frame = 0, sent;
  vi.stubGlobal("requestAnimationFrame",callback=>{ frames.set(++frame,callback); return frame; });
  const paint = () => {
    const pending = Array.from(frames.values());
    frames.clear();
    for (const callback of pending) callback(0);
  };
  const hidden = vi.spyOn(document,"hidden","get").mockReturnValue(true);
  vi.stubGlobal("fetch",async (path,init)=>{
    if (path==="/mobile/threads") return Response.json({...scope,threads:[{id:saved,title:"Chat",provider:"managed"}]});
    if (path==="/mobile/history") return Response.json({turns});
    if (path==="/mobile/sync") return Response.json({unchanged:true});
    if (path==="/mobile/read") { reads.push(JSON.parse(init.body)); return Response.json({ok:true}); }
    if (path==="/mobile/send") {
      sent=JSON.parse(init.body).id;
      return new Response('{"text":"Delivered"}\n{"state":"complete"}\n');
    }
    throw Error("Unexpected route: "+path);
  });
  try {
    await import("../../apps/ai-pilot/mobile-ui.js");
    await idle();
    const history = el("history");
    history.getBoundingClientRect = () => ({top:10,bottom:200,height:190});
    const answers = el("transcript").querySelectorAll("[data-answer]");
    expect(answers).toHaveLength(4);
    const visible = () => ({top:40,bottom:100,height:60});
    answers[0].getBoundingClientRect = visible;
    answers[1].getBoundingClientRect = () => ({top:150,bottom:240,height:90});
    answers[2].getBoundingClientRect = visible;
    answers[3].getBoundingClientRect = visible;
    paint();
    expect(reads).toEqual([]);
    hidden.mockReturnValue(false);
    history.dispatchEvent(new Event("scroll"));
    expect(reads).toEqual([]);
    paint();
    expect(reads).toHaveLength(2);
    expect(reads).toContainEqual({...scope,thread:saved,throughId:turns[3].id+"-answer"});
    expect(reads).toContainEqual({...scope,thread:saved,throughId:turns[0].id+"-answer"});
    answers[1].getBoundingClientRect = visible;
    history.dispatchEvent(new Event("scroll"));
    const modal = document.createElement("dialog");
    document.body.append(modal);
    modal.showModal();
    paint();
    expect(reads).toHaveLength(2);
    modal.close();
    await idle();
    paint();
    expect(reads.at(-1).throughId).toBe(turns[1].id+"-answer");
    modal.remove();
    el("prompt").value="Next question";
    el("compose").dispatchEvent(new Event("submit",{cancelable:true}));
    await idle();
    expect(reads).toHaveLength(3);
    el("transcript").querySelector('[data-through-id="'+sent+'-answer"]').getBoundingClientRect = visible;
    paint();
    expect(reads.at(-1)).toEqual({...scope,thread:saved,throughId:sent+"-answer"});
    history.dispatchEvent(new Event("scroll"));
    paint();
    expect(reads).toHaveLength(4);
    history.dispatchEvent(new Event("scroll"));
    const chat = el("chat");
    const placeholder = document.createComment("unmounted");
    chat.replaceWith(placeholder);
    try { paint(); } finally { placeholder.replaceWith(chat); }
    expect(reads).toHaveLength(4);
  } finally {
    hidden.mockRestore();
    window.dispatchEvent(new Event("pagehide"));
  }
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
  el("older").click();
  await vi.waitFor(()=>expect(el("transcript").querySelector("[data-turn]")?.dataset.turn).toBe(turns[2].id));
  await idle();
  el("older").click();
  await vi.waitFor(()=>expect(el("older").hidden).toBe(true));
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

it.each([
  ["registrationSave","request"], ["memorySave","body"], ["delete","request"], ["registrationSave","logout"],
])("recovers a stalled mobile company %s during %s without replay", async (write,phase) => {
  const company = { id:"studio",name:"Studio",work:[] };
  const source = { key:"brief",revision:1,title:"Brief",kind:"note",note:"Old",location:"",approved:false,companyIds:[company.id],workIds:[] };
  const delayed = Promise.withResolvers(), calls = [];
  let signal;
  vi.stubGlobal("fetch", async (path, init) => {
    if (path === "/mobile/threads") return Response.json({account:"alice",historyGeneration:3,threads:[],opc:"profiles"});
    if (path === "/mobile/sync") return Response.json({unchanged:true});
    if (path === "/mobile/logout") return Response.json({});
    if (path !== "/mobile/opc") throw Error("Unexpected route " + path);
    const body = JSON.parse(init.body);
    calls.push(body);
    if (body.action === write) {
      signal = init.signal;
      if (phase === "body") return {ok:true,json:()=>delayed.promise};
      return delayed.promise;
    }
    return Response.json({
      list:{companies:[company],version:1},
      read:{id:company.id,profile:company,revision:1,registrationAvailable:true},
      registrationRead:{id:company.id,registration:null,revision:0},
      memoryList:{id:company.id,companies:[company],items:[source]},
    }[body.action]);
  });
  const content = el("opcContent");
  const press = async button => { button.click(); await vi.advanceTimersByTimeAsync(0); };
  vi.useFakeTimers();
  try {
    await import("../../apps/ai-pilot/mobile-ui.js");
    await idle();
    el("tools").open = el("opc").open = true;
    el("opc").ontoggle();
    await vi.advanceTimersByTimeAsync(0);
    await press(content.querySelector("button"));
    let field;
    if (write === "delete") {
      await press(content.lastElementChild);
      await press(content.querySelector("[aria-describedby=opcConfirmAction]:not([data-opc-cancel])"));
    } else {
      if (write === "registrationSave") {
        await press(content.querySelector("[data-registration-open]"));
        field = content.querySelector("[name=legalName]");
      } else {
        await press(content.querySelector("[data-memory-open]"));
        const row = content.querySelector("[data-memory-library] details");
        row.open = true;
        await press(row.querySelector("button"));
        field = content.querySelector("textarea");
      }
      field.value = "Draft";
      field.dispatchEvent(new Event("input",{bubbles:true}));
      await press(content.querySelector("button[type=submit]"));
    }
    expect(calls.at(-1)).toMatchObject({action:write,account:"alice",historyGeneration:3});
    expect(content.inert).toBe(true);
    const count = calls.length;
    if (phase === "logout") await press(el("logout"));
    else await vi.advanceTimersByTimeAsync(write === "delete" ? 15_000 : 30_000);
    expect(content.inert).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(calls).toHaveLength(count);
    if (phase === "logout") expect(content.textContent).toBe("");
    else if (write === "delete") {
      expect(el("opcStatus").querySelector("button")).toBeNull();
      await press(content.querySelector("[data-opc-cancel]"));
    } else {
      expect(field.value).toBe("Draft");
      expect(field.readOnly).toBe(true);
      await press(el("opcStatus").querySelector("button"));
      expect(calls[count].action).toBe(write === "memorySave" ? "memoryList" : "registrationRead");
      const draft = content.querySelector("[name=legalName],textarea");
      expect(draft.value).toBe("Draft");
      expect(draft.readOnly).toBe(false);
    }
    delayed.resolve(phase === "body" ? source : Response.json({error:{code:"signed_out"}},{status:401}));
    await vi.advanceTimersByTimeAsync(0);
    expect(el("login").hidden).toBe(phase !== "logout");
    expect(calls.filter(body=>body.action===write)).toHaveLength(1);
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    vi.useRealTimers();
  }
});

it("allows undo and requires a new removal after a conflicting revision", async () => {
  const removeRevisions = [];
  let revision = 1;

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
  vi.useFakeTimers();
  try {
    const remove = () => el("reminderList").querySelector("button").click();
    remove();
    await vi.advanceTimersByTimeAsync(9999);
    expect(removeRevisions).toEqual([]);
    expect(el("reminderList").textContent).toContain("Undo");
    remove();
    await vi.advanceTimersByTimeAsync(10001);
    expect(removeRevisions).toEqual([]);
    remove();
    await vi.advanceTimersByTimeAsync(10001);
    expect(removeRevisions).toEqual([1]);
    expect(el("status").textContent).toBe(mobileCatalog("en").messages.reminders_changed);
    remove();
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(10001);
    expect(removeRevisions).toEqual([1]);
    remove();
    await vi.advanceTimersByTimeAsync(10001);
    expect(removeRevisions).toEqual([1,2]);
  } finally { vi.useRealTimers(); }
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
      if (path==="reminders") return Response.json({revision:1,reminders:[{id:saved,title:"Daily",time:"08:00",timeZone:"UTC",nextAt:due?86400000:0}]});
      reads++;
      return Response.json({reminders:due?[{title:"Daily",scheduledFor:1,recordedAt:2}]:[],lines:[]});
    };
    const clear=installReminders({el,t,api,action:fn=>fn(),owner:()=>"alice",locale:"en",status:()=>{}});
    el("tools").open=el("reminderPanel").open=true;
    el("reminderPanel").dispatchEvent(new Event("toggle"));
    await vi.advanceTimersByTimeAsync(1);
    const button=el("reminderList").querySelector("button");
    button.focus();
    expect(el("reminderList").textContent).toContain(new Date(0).toLocaleString("en"));
    el("reminderTitle").value="unsaved draft";
    due=true;
    await vi.advanceTimersByTimeAsync(15001);
    expect(el("todayList").textContent).toContain("Daily");
    expect(el("reminderTitle").value).toBe("unsaved draft");
    expect(el("reminderList").textContent).toContain(new Date(86400000).toLocaleString("en"));
    expect(document.activeElement).toBe(button);
    el("tools").open=false;
    el("tools").dispatchEvent(new Event("toggle"));
    const previous=reads;
    await vi.advanceTimersByTimeAsync(30001);
    expect(reads).toBe(previous);
    clear();
  } finally { vi.useRealTimers(); }
});

it("cancels delayed reminder removal when ownership, revision or panel visibility changes", async () => {
  const {installReminders} = await import("../../apps/ai-pilot/mobile-reminder-ui.js");
  vi.useFakeTimers();
  let account="alice", revision=1;
  const removed=[];
  const api=async (path,body) => {
    if (path==="reminders/remove") removed.push(body);
    if (path==="reminders") return Response.json({revision,reminders:[{id:saved,title:"Daily",time:"08:00",timeZone:"UTC"}]});
    return Response.json({reminders:[],lines:[]});
  };
  const clear=installReminders({el,t:key=>mobileCatalog("en").messages[key],api,action:fn=>fn(),owner:()=>account,locale:"en",status:()=>{}});
  const panel=el("reminderPanel");
  const refresh=async () => {
    panel.dispatchEvent(new Event("toggle"));
    await vi.advanceTimersByTimeAsync(1);
  };
  const remove=()=>el("reminderList").querySelector("button").click();
  try {
    el("tools").open=panel.open=true;
    await refresh();
    remove();
    account="bob";
    await vi.advanceTimersByTimeAsync(10001);
    account="alice";
    remove();
    revision++;
    await refresh();
    await vi.advanceTimersByTimeAsync(10001);
    remove();
    panel.open=false;
    await refresh();
    panel.open=true;
    await refresh();
    await vi.advanceTimersByTimeAsync(10001);
    remove();
    clear();
    await vi.advanceTimersByTimeAsync(10001);
    expect(removed).toEqual([]);
  } finally { clear(); vi.useRealTimers(); }
});

it.each(["title","time","unchanged"])("only resets the submitted reminder draft after a delayed save (%s)", async change => {
  const {installReminders}=await import("../../apps/ai-pilot/mobile-reminder-ui.js");
  const reply=Promise.withResolvers();
  let save;
  const api=async path=>path==="reminders/create" ? reply.promise :
    Response.json({revision:0,reminders:[],lines:[]});
  const clear=installReminders({el,t:key=>key,api,action:fn=>{save=fn();},owner:()=>"alice",locale:"en",status:()=>{}});
  try {
    el("tools").open=el("reminderPanel").open=true;
    await el("reminderPanel").ontoggle();
    await vi.waitFor(()=>expect(el("todayList").children.length).toBe(1));
    const title=el("reminderTitle"), time=el("reminderTime");
    title.value="First";
    time.value="09:00";
    el("reminderForm").dispatchEvent(new Event("submit",{cancelable:true}));
    if (change==="title") title.value="Second";
    if (change==="time") time.value="11:00";
    reply.resolve(Response.json({}));
    await save;
    expect(title.value).toBe(change==="unchanged" ? "" : change==="title" ? "Second" : "First");
    if (change!=="unchanged") expect(time.value).toBe(change==="time" ? "11:00" : "09:00");
  } finally { clear(); }
});

it("keeps unavailable token counts distinct from zero in the shared account report", async () => {
  const {showAccountUsage} = await import("../../apps/ai-pilot/usage-view.js");
  const {messages} = mobileCatalog("en");
  const report = el("usageText");
  const data = {available:2500000,byokTodayUTC:{settled:0,pending:500},byokPendingBeforeTodayUTC:0};
  showAccountUsage(report,data, key=>messages[key],"en");
  expect(report.textContent).toContain("Data unavailable");
  expect(report.textContent).not.toContain("Total tokens");
  const totals = {tokens:null,input:null,output:0,cost:3};
  showAccountUsage(report,{...data,breakdown:[{source:"wallet",...totals,models:[{model:"<literal/model>",...totals}]}]},key=>messages[key],"en");
  expect(report.querySelector("details h4").textContent).toBe("<literal/model>");
  expect(report.querySelector("details h4").children).toHaveLength(0);
  expect([...report.querySelectorAll("details bdi")].map(el=>el.textContent)).toEqual(["USD 0.000003","—","—","0"]);
  const personal = {...data, byokTodayUTC:{settled:3,pending:500},
    breakdown:[{source:"openrouter",...totals,models:[]}]};
  showAccountUsage(report, personal, key=>messages[key],"en");
  expect(report.textContent.match(/USD 0\.000003/g)).toHaveLength(1);
  expect(report.textContent).toContain("USD 0.0005");
  const native = report.textContent;
  showAccountUsage(report, personal, key=>messages[key],"en", () => "legacy display");
  expect(report.textContent).toEqual(native);
});

it("offers a fixed download link without a handoff or installation requirement", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", {onLine:true,clipboard:{writeText}});
  const calls = [];
  vi.stubGlobal("fetch",vi.fn(async path => {
    calls.push(path);
    if (path.endsWith("/threads")) return Response.json({account:"alice",threads:[{id:saved,title:"Saved",provider:"managed"}]});
    if (path.endsWith("/send")) return new Response('{"text":"This task needs a computer."}\n{"state":"complete","computerNeeded":true}\n');
    return Response.json({turns:[{id:"ordinary",prompt:"Quote me",answer:"This task needs a computer.",state:"complete"}],next:null});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(el("threads").value).toBe(saved));
  await idle();
  expect(document.querySelector("[data-computer-options]")).toBeNull();
  el("prompt").value = "Open Excel";
  el("compose").dispatchEvent(new SubmitEvent("submit",{cancelable:true,submitter:el("send")}));
  await idle();
  const options = document.querySelector("[data-computer-options]");
  expect(options.textContent).toContain("cloud PC");
  expect(options.querySelector("a").href).toBe("https://startupbot.ai/en/download/");
  expect(options.querySelector("a").rel).toContain("noreferrer");
  expect(writeText).not.toHaveBeenCalled();
  options.querySelector("button").click();
  expect(writeText).toHaveBeenCalledWith("https://startupbot.ai/en/download/");
  expect(calls.filter(path=>path.endsWith("/desktop-draft"))).toEqual([]);
  expect(el("prompt").disabled).toBe(false);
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
  expect(document.querySelectorAll("[data-computer-options] a")).toHaveLength(1);
  expect(choices).toEqual([]);
  await click("Transfer draft to a computer");
  await click("Cancel");
  expect(choices).toEqual([undefined]);
  await click("Transfer draft to a computer");
  await click("Desk · abc123");
  expect(choices).toEqual([undefined,undefined,"fixture-proof"]);
  expect(el("transcript").textContent).toContain("Draft opened");
  expect(document.querySelector("[data-computer-options]")).toBeNull();
  expect(document.querySelector("[data-transfer]")).toBeNull();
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
    if(path.endsWith("/ai-routines/quote")) { expect(JSON.parse(init.body).afterLogout).toBe(true); return Response.json({model:"fixture-model",totalMicros:enabled.length?30000:90000,perRunMicros:enabled.length?10000:30000}); }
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
    expect(enabled[0]).toMatchObject({account:"alice",consent:"schedule-managed-ai-account",prompt:"fixture prompt",runs:3,totalMicros:90000});
  } finally {vi.unstubAllGlobals();}
});

it("shows exhausted runs and uncertain receipts without offering another stop",async()=>{
  const id=crypto.randomUUID();
  vi.stubGlobal("fetch",vi.fn(async path=>{
    if(path==="/mobile/threads") return Response.json({account:"alice",threads:[]});
    if(path.endsWith("/ai-routines/list")) return Response.json({schedules:[{id,prompt:"fixture",time:"09:00",timeZone:"UTC",model:"fixture",cap:3100,remaining:0,active:1,expires:Date.now()+86400000}],
      runs:[{routine:id,due:Date.UTC(2026,0,15,9),status:"unconfirmed",output:"Unsettled text"}]});
    return Response.json({});
  }));
  await import("../../apps/ai-pilot/mobile-ui.js");await idle();
  el("tools").open=el("aiRoutinePanel").open=true;
  await el("aiRoutinePanel").ontoggle();
  await vi.waitFor(()=>expect(el("aiRoutineList").textContent).toContain("Outcome unconfirmed"));
  expect(el("aiRoutineList").textContent).toContain("Runs remaining 0");
  expect(el("aiRoutineList").textContent).toContain("Maximum cost per run $0.0031");
  expect(el("aiRoutineList").textContent).toContain(new Date(Date.UTC(2026,0,15,9)).toLocaleString("en",{timeZone:"UTC"}));
  expect(el("aiRoutineList").textContent).not.toContain("Unsettled text");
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
  ["pt-BR","podem continuar e gerar cobranças","não permite retirar rascunhos nem outras cópias já enviadas a outro dispositivo"],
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

it("launches the shared Zalo demo with one click while preserving a separate unsent draft", async () => {
  mountPage("vi");
  const calls = [];
  vi.stubGlobal("fetch", async (path, init) => {
    if (path === "/mobile/threads") return Response.json({ account:"alice",historyGeneration:0,zaloTrial:true,
      threads:[{id:saved,title:"Demo",provider:"managed"}] });
    if (path === "/mobile/history") return Response.json({ turns: calls.length
      ? [{id:saved,prompt:"/zalo",answer:"Zalo Bot giả lập",state:"complete",created:Date.now()}] : [] });
    if (path === "/mobile/zalo-trial") {
      calls.push(JSON.parse(init.body)); return new Response('{"state":"complete"}\n');
    }
    throw Error("Unexpected route "+path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(el("chat").hidden).toBe(false));
  await idle();
  expect(el("zaloTrial").hidden).toBe(false);
  expect(el("zaloTrial").textContent).toContain("Thử Zalo Bot");
  el("prompt").value = "Nháp riêng";
  el("zaloTrial").click();
  await vi.waitFor(() => expect(el("transcript").textContent).toContain("Zalo Bot giả lập"));
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({account:"alice",thread:saved,historyGeneration:0,save:true,language:"vi"});
  expect(JSON.stringify(calls)).not.toContain("Nháp riêng");
  expect(el("prompt").value).toBe("Nháp riêng");
});

it("keeps the phone composer editable when the first Zalo feed arrives in the background",async()=>{
  const list={account:"alice",historyGeneration:0,zaloShop:true,threads:[]};
  vi.stubGlobal("fetch",async path=>{
    if(path==="/mobile/threads")return Response.json(list);
    if(path==="/mobile/sync")return Response.json({...list,zaloThreads:[saved],revision:"new",
      threads:[{id:saved,title:"Zalo · Bếp Mây",provider:"managed"}]});
    throw Error("Unexpected route "+path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(()=>expect(el("chat").hidden).toBe(false));
  await idle();
  el("prompt").focus();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(()=>expect([...el("threads").options].some(o=>o.value===saved)).toBe(true));
  expect(el("threads").value).toBe("");
  expect(el("prompt").disabled).toBe(false);
  expect(document.activeElement).toBe(el("prompt"));
});

it.each([["vi","Sổ ca"],["en","Shift"]])("keeps the mobile shift separate from orders and returns from the report to the same shop in %s",async(language,title)=>{
  mountPage(language);
  const {deskNav}=await import("../../apps/ai-pilot/zalo-hub-ui.js");
  const panel=document.createElement("dialog"),content=document.createElement("div");
  document.body.append(panel);panel.append(content);
  const request=vi.fn();
  const render=vi.fn();
  const nav=deskNav(panel,content,request,render);
  const dock=panel.querySelector("nav");
  const state={phase:"active",shop:{automatic:true},slot:"west",thread:saved,orders:[]};
  nav.draw({...state,shop:{automatic:false}});
  expect(dock.hidden).toBe(true);
  panel.scrollTop=390;
  nav.draw(state);
  expect(panel.scrollTop).toBe(0);
  expect(content.dataset.pane).toBe("orders");
  expect([...dock.children].map(button=>button.dataset.section)).toEqual(["orders","messages","stock","shift"]);
  for(const pane of ["messages","stock","shift"]){
    const button=dock.querySelector('[data-section="'+pane+'"]');
    expect(button.querySelector("svg")).not.toBeNull();
    button.click();
    expect(render).toHaveBeenLastCalledWith(pane);
    expect(content.dataset.pane).toBe(pane);
    expect(button.getAttribute("aria-current")).toBe("page");
  }
  panel.scrollTop=170;
  nav.draw({...state,revision:3});
  expect(panel.scrollTop).toBe(170);
  expect(dock.querySelector("[aria-current]").textContent).toBe(title);
  content.inert=true;nav.go("report");expect(request).not.toHaveBeenCalled();
  content.inert=false;nav.go("report");
  expect(request).toHaveBeenCalledWith("statement",{period:"month"});
  nav.draw({phase:"statement"});
  dock.firstElementChild.click();
  expect(request).toHaveBeenLastCalledWith("sync",{slot:"west",thread:saved,revision:undefined});
  nav.draw(state);
  expect(content.dataset.pane).toBe("orders");
  nav.reset();nav.draw({phase:"statement"});
  expect(dock.hidden).toBe(true);
  expect(content.dataset.pane).toBeUndefined();
});

it("filters receivables across pages without modifying the book or submitting a payment",async()=>{
  mountPage("vi");
  const {drawStatement}=await import("../../apps/ai-pilot/zalo-statement-ui.js");
  const root=document.createElement("div"),request=vi.fn();
  document.body.append(root);
  const totals=Object.fromEntries("finished goods fees gross received returned net opening issued recovered advances cod refund".split(" ").map(key=>[key,0]));
  const orders=Array.from({length:23},(_,i)=>({id:"DH"+(100+i),party:"KH"+(100+i),age:i,due:50000,total:50000,items:[]}));
  const account={name:"Bếp Mây",slot:"main",orders,book:"test001"};
  drawStatement(root,{period:"all",today:"2026-12-26",current:true,accounts:[account],sources:[account],totals:{...totals,unsettled:1150000}},request,()=>{});
  const search=root.querySelector("input[type=search]");
  const check=(value,count,amount)=>{
    search.value=value;search.dispatchEvent(new Event("input"));
    expect(root.querySelectorAll("article")).toHaveLength(count);
    expect(search.nextElementSibling.textContent).toContain(amount);
  };
  check("dh100",1,"50.000 ₫");check("KH122",1,"50.000 ₫");check("khong co",0,"0 ₫");check("bep may",20,"1.150.000 ₫");
  Array.from(root.querySelectorAll("button")).find(b=>b.textContent==="Xem thêm").click();
  expect(root.querySelectorAll("article")).toHaveLength(23);
  expect(request).not.toHaveBeenCalled();
  expect(orders[0].id).toBe("DH100");
});

it("starts with a writable composer when only an inactive shop history remains",async()=>{
  const list={account:"alice",historyGeneration:0,zaloThreads:[saved],
    threads:[{id:saved,title:"Zalo · Bếp Mây",provider:"managed"}]};
  vi.stubGlobal("fetch",async path=>{
    if(path==="/mobile/threads" || path==="/mobile/sync")return Response.json(list);
    throw Error("Unexpected route "+path);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(()=>expect(el("chat").hidden).toBe(false));
  await idle();
  expect([...el("threads").options].some(option=>option.value===saved)).toBe(true);
  expect(el("threads").value).toBe("");
  expect(el("prompt").disabled).toBe(false);
});

it("offers reconciliation on a closed shift in a connected shop only for the current receipt",async()=>{
  mountPage("vi");
  const {drawStatement}=await import("../../apps/ai-pilot/zalo-statement-ui.js");
  const root=document.body.appendChild(document.createElement("div")),request=vi.fn();
  const totals=Object.fromEntries("finished goods fees gross received returned net opening issued recovered advances cod refund unsettled".split(" ").map(k=>[k,0]));
  const handoffs=[
    {id:"DH123",version:3,closed:true,printState:"changed"},
    {id:"DH123",version:2,closed:true,historical:true,printState:"changed"},
    {id:"DH456",version:4,printState:"changed"},
    {id:"DH789",version:5,closed:true,transfer:{provider:"sapo",state:"unknown"}},
  ];
  const account={name:"Bếp Mây",slot:"main",book:"active-book",orders:[],handoffs};
  drawStatement(root,{period:"all",today:"2026-12-27",current:true,accounts:[account],sources:[account],totals},request,()=>{});
  const controls=[...root.querySelectorAll("button")].filter(b=>b.textContent.includes("DH"));
  expect(controls).toHaveLength(2);
  controls.forEach(button=>button.click());
  expect(request).toHaveBeenNthCalledWith(1,"reconcileOffline",expect.objectContaining({book:"active-book",id:"DH123",version:3,resolution:"checkPrint"}));
  expect(request).toHaveBeenNthCalledWith(2,"reconcileOffline",expect.objectContaining({book:"active-book",id:"DH789",version:5,resolution:"checkTransfer"}));
});
