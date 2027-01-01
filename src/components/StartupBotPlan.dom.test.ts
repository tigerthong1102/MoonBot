// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://app.startupbot.ai/"}
import {act,createElement} from "react";
import {createRoot} from "react-dom/client";
import {beforeEach,afterEach,expect,it,vi} from "vitest";
import {StartupBotPlan} from "./StartupBotPlan";
import {serverFetch} from "@/lib/relay-server";
import {loadLocale, t} from "@/lib/i18n";
import {browserPlanItems, type BrowserPlanEntry} from "./BrowserPlanLinks";

vi.mock("@/lib/relay-server",()=>({serverFetch:vi.fn()}));
beforeEach(async()=>{await loadLocale("vi")});
function menuFixture(){
 let plan:BrowserPlanEntry|undefined;
 return {
   onMenuPlan:(entry?:BrowserPlanEntry)=>{plan=entry},
   open:()=>browserPlanItems(plan)[0]!.onSelect(),
   current:()=>plan
 };
}
let root:ReturnType<typeof createRoot>;
const full={ready:true,via:'app',plan:'plus',email:'test@example.org',remaining:99.93,ends:Date.now()+200000,models:['openrouter/auto','openai/test']};
async function render(){
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const node=document.createElement("div");document.body.append(node);root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan)));
}
afterEach(async()=>{await act(async()=>root.unmount());document.body.replaceChildren();localStorage.clear();vi.unstubAllGlobals();vi.resetAllMocks()});
it('refreshes an open app after payment and clears plan when entitlement ends',async()=>{
 let active=false;
 vi.mocked(serverFetch).mockImplementation(async()=>Response.json(active?full:{ready:false}));
 await render();expect(document.querySelector('[data-startupbot-plan]')).toBeNull();
 active=true;await act(async()=>{window.dispatchEvent(new Event("focus"))});
 const b=document.querySelector<HTMLButtonElement>('[data-startupbot-plan]')!;
 expect(b?.textContent).toBe("Plus");await act(async()=>b.click());
 expect(document.body.textContent).toContain("99,93%");
 active=false;await act(async()=>{window.dispatchEvent(new Event("pageshow"))});
 expect(document.querySelector('dialog')).toBeNull();expect(document.body.textContent).not.toContain(full.email);
});
it('does not substitute a browser purchase when a verified account has no plan',async()=>{
 localStorage.setItem('sb.plan.refresh.v1',String(Date.now()));
 const request=vi.fn();vi.stubGlobal('fetch',request);
 vi.mocked(serverFetch).mockResolvedValue(Response.json({ready:false}));
 await render();expect(serverFetch).toHaveBeenCalledTimes(1);expect(request).not.toHaveBeenCalled();expect(document.querySelector('button')).toBeNull();
});
it('return marker alone cannot grant access to a temporary workspace',async()=>{
 localStorage.setItem('sb.plan.refresh.v1',String(Date.now()));
 vi.mocked(serverFetch).mockResolvedValueOnce(Response.json({via:'purchase'}))
  .mockResolvedValueOnce(Response.json({ready:false},{status:401}));
 await render();
 expect(serverFetch).toHaveBeenCalledTimes(2);
 expect(serverFetch).toHaveBeenLastCalledWith('https://startupbot.ai/billing/plan/status',expect.objectContaining({credentials:'include',redirect:'error'}));
 expect(document.querySelector('button')).toBeNull();
});
it('uses the verified plan from the web home composer and preserves the chosen model',async()=>{
 const post=vi.fn(),prepare=vi.fn();
 vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method==='POST'){const data=JSON.parse(String(options.body));if(data.prepare){prepare(data);return Response.json({prepared:true})}post(data);return new Response('{"text":"Hello "}\n{"text":"there"}\n{"done":true}\n',{headers:{"Content-Type":"application/x-ndjson"}})}
   return Response.json({...full,models:['openai/test','qwen/qwen4-max']});
 });
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const node=document.body.appendChild(document.createElement('div'));root=createRoot(node);
 const menu=menuFixture();
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,onMenuPlan:menu.onMenuPlan,draft:'Hi'},'free guest')));
 expect(node.textContent).not.toContain('free guest');
 expect(node.querySelector("header [data-startupbot-plan]")).toBeNull();
 await act(async()=>menu.open());
 const dialog=document.querySelector("dialog")!;
 expect(dialog.querySelector("select,textarea,form,input,[role=menu]")).toBeNull();
 expect(dialog.querySelector("progress")).toBeTruthy();
 await act(async()=>dialog.querySelector('button')!.click());
 const picker=node.querySelector<HTMLButtonElement>('[data-guest-model]')!;
 await act(async()=>picker.click());
 expect(node.querySelectorAll('[role=menuitemradio]')).toHaveLength(2);
 await act(async()=>Array.from(node.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')).find(b=>b.textContent?.includes('Qwen'))!.click());
 expect(picker.textContent).toContain('Qwen 4 Max');
 expect(prepare).toHaveBeenCalledExactlyOnceWith({prepare:true,model:'qwen/qwen4-max'});
 expect(post).not.toHaveBeenCalled();
 await act(async()=>node.querySelector('textarea')!.focus());
 expect(prepare).toHaveBeenCalledTimes(1);
 await act(async()=>node.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
 expect(post).toHaveBeenCalledExactlyOnceWith({model:'qwen/qwen4-max',text:'Hi',stream:true,id:expect.any(String)});
 expect(node.textContent).toContain('Hello there');
 const copy = node.querySelector<HTMLButtonElement>('button[aria-label="'+t("paidChat.copyAnswer")+'"]')!;
 const desktopCopy = vi.fn().mockResolvedValue(true);
 vi.stubGlobal("ogb", {copyText:desktopCopy});
 const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Unavailable"));
 try {
   await act(async()=>copy.click());
   expect(write).toHaveBeenCalledExactlyOnceWith("Hello there");
   expect(desktopCopy).toHaveBeenCalledExactlyOnceWith("Hello there");
   expect(node.textContent).toContain(t("chat.copyMessageDone"));
 } finally { write.mockRestore(); }

 expect(node.querySelector('summary')?.getAttribute('aria-label')).toBe('Thời gian phản hồi');
 expect(node.querySelector('details')?.open).toBe(false);
 expect(node.querySelector('details')?.textContent).toContain('Chữ đầu tiên');
 expect(node.querySelector('textarea')!.value).toBe('');
});
it('sends on verified credit at zero weekly balance and blocks again when the credit clears',async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const scope="a".repeat(64), posted=vi.fn();
 let extra: Record<string,unknown> = {creditAvailable:true,settling:true};
 vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method==="POST"){
     posted(JSON.parse(String(options.body)));
     extra={exhausted:true};
     return Response.json({reply:"OK"});
   }
   return Response.json({...full,remaining:0,chatScope:scope,canPrepare:false,...extra});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hello"})));
 const send=()=>node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
 expect(send().disabled).toBe(true);
 for(const state of [{creditAvailable:"true"},{creditAvailable:true,receiptReview:true},{creditAvailable:true,reconciling:true}]){
   extra=state;
   await act(async()=>{window.dispatchEvent(new Event("focus"))});
   expect(send().disabled).toBe(true);
 }
 extra={creditAvailable:true};
 await act(async()=>{window.dispatchEvent(new Event("focus"))});
 expect(send().disabled).toBe(false);
 expect(node.textContent).not.toContain(t("paidChat.exhausted"));
 await act(async()=>send().click());
 expect(posted).toHaveBeenCalledExactlyOnceWith({text:"Hello",model:"openrouter/auto",stream:true,chatScope:scope,id:expect.any(String)});
 expect(node.textContent).toContain(t("paidChat.exhausted"));
});
it('defaults to Smart Auto and searches live models and directory',async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.mocked(serverFetch).mockImplementation(async()=>Response.json({...full,models:['deepseek/deepseek-v4-flash','openrouter/auto','openai/gpt-6.3-astra'],directory:['media/video-demo']}));
 const node=document.createElement("div");document.body.append(node);root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true})));
 const picker=node.querySelector<HTMLButtonElement>('form [data-guest-model]')!;
 expect(picker.textContent).toContain("Smart Auto");await act(async()=>picker.click());
 expect(node.textContent).toContain("Smart Auto");
 expect(node.textContent).toContain("OpenRouter Auto Router");
 const input=node.querySelector<HTMLInputElement>('input[type=search]')!;
 expect(node.querySelectorAll('[role=menuitemradio]')).toHaveLength(3);
 expect(node.textContent).toContain("media/video-demo");
 expect(input.placeholder).toBe("Tìm trong 2 mô hình");
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"ChatGPT");input.dispatchEvent(new Event("input",{bubbles:true}))});
 expect(node.querySelectorAll('[role=menuitemradio]')).toHaveLength(1);
 expect(node.querySelector('[role=menuitemradio]')!.textContent).toContain('GPT-6.3 Astra');
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"deepseek v4 flash");input.dispatchEvent(new Event("input",{bubbles:true}))});
 expect(node.querySelectorAll('[role=menuitemradio]')).toHaveLength(1);
 expect(node.querySelector('[role=menuitemradio]')!.textContent).toContain('DeepSeek V4 Flash');
});
it("never prepares an unsupported plan while typing and resumes on a supported entitlement",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.useFakeTimers();
 try {
  const posts=vi.fn();
  let canPrepare=false;
  vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method==="POST"){
    posts(JSON.parse(String(options.body)));
    return Response.json({prepared:canPrepare});
   }
   return Response.json({...full,chatScope:canPrepare?"next":"current",canPrepare});
  });
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,verifyOnSignIn:true})));
  const field=host.querySelector("textarea")!;
  await act(async()=>field.focus());
  for(const text of ["a","ab","abc"]){
   await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,text);
    field.dispatchEvent(new Event("input",{bubbles:true}));
    await vi.advanceTimersByTimeAsync(8500);
   });
  }
  expect(posts).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLButtonElement>("[data-composer-send]")!.disabled).toBe(false);
  canPrepare=true;
  await act(async()=>{window.dispatchEvent(new Event("focus"))});
  expect(posts).toHaveBeenCalledExactlyOnceWith({prepare:true,model:"openrouter/auto"});
 } finally {vi.useRealTimers()}
});

it('refreshes a focused draft once, without its text or indefinite polling',async()=>{
 vi.useFakeTimers();
 try{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const prepared=vi.fn();
  vi.mocked(serverFetch).mockImplementation(async(_url,opts)=>{
    if(opts?.method==='POST'){prepared(JSON.parse(String(opts.body)));return Response.json({prepared:true})}
    return Response.json(full);
  });
  const node=document.createElement('div');document.body.append(node);root=createRoot(node);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true})));
  const area=node.querySelector('textarea')!;
  await act(async()=>{area.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,'private draft');area.dispatchEvent(new Event('input',{bubbles:true}))});
  expect(prepared).toHaveBeenCalledTimes(1);
  await act(async()=>{await vi.advanceTimersByTimeAsync(8300)});
  expect(prepared.mock.calls).toEqual([[{prepare:true,model:'openrouter/auto'}],[{prepare:true,model:'openrouter/auto'}]]);
  await act(async()=>{await vi.advanceTimersByTimeAsync(30000)});
  expect(prepared).toHaveBeenCalledTimes(2);
 }finally{vi.useRealTimers()}
});
it('retries a failed first account lookup without exposing the draft to the provider setup',async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const calls = vi.mocked(serverFetch);
  calls.mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(Response.json(full))
    .mockResolvedValueOnce(Response.json({prepared:true}));
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  const onDraftTaken=vi.fn();
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,verifyOnSignIn:true,draft:"Private question",onDraftTaken},"Connect API")));
  expect(onDraftTaken).not.toHaveBeenCalled();
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).not.toContain("Connect API");
  expect(host.textContent).not.toContain("Private question");
  expect(calls).toHaveBeenCalledTimes(1);
  await act(async()=>host.querySelector("button")!.click());
  expect(onDraftTaken).toHaveBeenCalledExactlyOnceWith("Private question");
  expect(host.querySelector("textarea")?.value).toBe("Private question");
  expect(host.querySelector("[data-guest-model]")?.textContent).toContain("Smart Auto");
  expect(calls.mock.calls.map(([,options])=>options?.body)).toEqual([undefined,undefined,JSON.stringify({prepare:true,model:"openrouter/auto"})]);
});
it("guards a file-only draft and its pending reply until the paid turn succeeds",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const confirm=vi.fn(()=>false);
  vi.stubGlobal("confirm",confirm);
  const confirmExit={current:null as null|(()=>boolean)};
  const pending=Promise.withResolvers<Response>();
  vi.mocked(serverFetch).mockImplementation(async(_path,opts)=>{
    if(opts?.method!=="POST")return Response.json({...full,chatScope:"owner",attachments:true});
    return JSON.parse(String(opts.body)).prepare?Response.json({prepared:true}):pending.promise;
  });
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,confirmExit})));
  expect(confirmExit.current?.()).toBe(true);
  const input=host.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async()=>host.querySelector<HTMLButtonElement>(`button[aria-label="${t("composer.attachFiles")}"]`)!.click());
  Object.defineProperty(input,"files",{value:[new File(["private"],"note.txt",{type:"text/plain"})]});
  await act(async()=>{input.dispatchEvent(new Event("change",{bubbles:true}))});
  await act(async()=>{await vi.dynamicImportSettled()});
  expect(host.textContent).toContain("note.txt");
  expect(host.querySelector("textarea")!.value).toBe("");
  await act(async()=>host.querySelector<HTMLButtonElement>(`button[aria-label="${t("chat.newChatHintButton")}"]`)!.click());
  expect(confirm).toHaveBeenLastCalledWith(t("paidChat.confirmNew"));
  expect(host.textContent).toContain("note.txt");
  confirm.mockClear();
  expect(confirmExit.current?.()).toBe(false);
  await act(async()=>host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
  expect(host.querySelector("textarea")!.readOnly).toBe(true);
  expect(confirmExit.current?.()).toBe(false);
  await act(async()=>pending.resolve(Response.json({reply:"Done"})));
  expect(confirmExit.current?.()).toBe(true);
  expect(confirm).toHaveBeenCalledTimes(2);
  const start=host.querySelector<HTMLButtonElement>(`button[aria-label="${t("chat.newChatHintButton")}"]`)!;
  await act(async()=>start.click());
  expect(confirm).toHaveBeenLastCalledWith(t("paidChat.confirmNew"));
  expect(host.textContent).toContain("Done");
  confirm.mockReturnValueOnce(true);
  await act(async()=>start.click());
  expect(host.textContent).not.toContain("Done");
  await act(async()=>start.click());
  expect(confirm).toHaveBeenCalledTimes(4);

});
it("conceals and restores the same paid draft, file and transcript across an empty model inventory",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let models=full.models;
  const sent:string[]=[];
  vi.mocked(serverFetch).mockImplementation(async(_path,opts)=>{
    if(opts?.method!=="POST")return Response.json({...full,chatScope:"owner",attachments:true,models});
    const body=JSON.parse(String(opts.body));
    if(body.prepare)return Response.json({prepared:true});
    sent.push(body.text);
    return Response.json({reply:"First answer"});
  });
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"First question"},"Unpaid")));
  await act(async()=>host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
  expect(host.textContent).toContain("First answer");
  const field=host.querySelector("textarea")!;
  act(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Unsent question");
    field.dispatchEvent(new Event("input",{bubbles:true}));
  });
  const input=host.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async()=>host.querySelector<HTMLButtonElement>(`button[aria-label="${t("composer.attachFiles")}"]`)!.click());
  Object.defineProperty(input,"files",{value:[new File(["private"],"private.txt",{type:"text/plain"})]});
  await act(async()=>{input.dispatchEvent(new Event("change",{bubbles:true}))});
  await act(async()=>{await vi.dynamicImportSettled()});
  expect(host.textContent).toContain("private.txt");
  const focus=()=>act(async()=>{window.dispatchEvent(new Event("focus"))});
  models=[];
  await focus();
  expect(host.textContent).toContain(t("paidChat.verifyFailed"));
  expect(host.textContent).not.toMatch(/private.txt|First answer|Unpaid/);
  expect(host.querySelector("textarea")).toBeNull();
  models=full.models;
  await focus();
  expect(host.querySelector("textarea")?.value).toBe("Unsent question");
  expect(host.textContent).toContain("First answer");
  expect(host.textContent).toContain("private.txt");
  expect(sent).toEqual(["First question"]);
});

it('keeps an unpaired buyer on the verification screen until payment is confirmed',async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json({ready:false,pending:true,review:true}))
    .mockResolvedValueOnce(Response.json(full))
    .mockResolvedValueOnce(Response.json({prepared:true}));
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"keep this"},"Guest")));
  expect(host.textContent).toContain("không cần thanh toán lại");
  expect(host.textContent).not.toContain("Guest");
  expect(host.querySelector("textarea")).toBeNull();
  await act(async()=>host.querySelector("button")!.click());
  expect(host.querySelector("textarea")?.value).toBe("keep this");
});
it("activates a delayed purchase in the foreground without reloading or sending the draft",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  try {
    const requests:string[]=[];
    vi.mocked(serverFetch).mockImplementation(async(_url,options)=>{
      if(options?.method==="POST"){
        const body=JSON.parse(String(options.body));
        requests.push(body.prepare?"warm":"send");
        return Response.json({prepared:true});
      }
      requests.push("status");
      return Response.json(requests.length===1?{ready:false,paid:true}:full);
    });
    const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
    await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"new question"},"Guest")));
    expect(host.querySelector("textarea")).toBeNull();
    await act(async()=>{await vi.advanceTimersByTimeAsync(7000)});
    expect(host.querySelector("textarea")?.value).toBe("new question");
    await act(async()=>{await vi.advanceTimersByTimeAsync(22000)});
    expect(requests.filter(q=>q==="status")).toHaveLength(2);
    expect(requests).not.toContain("send");
  } finally { vi.useRealTimers() }
});
it("keeps a slow status poll after sign-in but immediately verifies a changed owner",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.useFakeTimers();
 try {
  const status=vi.fn(),slow=Promise.withResolvers<Response>(),stale=Promise.withResolvers<Response>();
  let settling=true,read:Promise<Response>|undefined;
  vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method==="POST")return Response.json({prepared:true});
   status();
   return read??Response.json({...full,settling,reconciling:settling});
  });
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,verifyOnSignIn:true,draft:"private draft"})));
  const send=()=>host.querySelector<HTMLButtonElement>("[data-composer-send]")!;
  expect(send().disabled).toBe(true);
  status.mockClear();read=slow.promise;
  await act(async()=>{await vi.advanceTimersByTimeAsync(7000)});
  expect(status).toHaveBeenCalledTimes(1);
  await act(async()=>{await vi.advanceTimersByTimeAsync(8000)});
  expect(status).toHaveBeenCalledTimes(1);
  settling=false;read=undefined;
  await act(async()=>slow.resolve(Response.json({...full,settling:false,reconciling:false})));
  expect(send().disabled).toBe(false);
  expect(host.querySelector("textarea")?.value).toBe("private draft");

  read=stale.promise;
  await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});
  expect(send().disabled).toBe(true);
  const owner=Promise.withResolvers<Response>();
  read=owner.promise;
  await act(async()=>{window.dispatchEvent(new Event("focus"))});
  expect(host.querySelector("textarea")).toBeNull();
  await act(async()=>owner.resolve(Response.json({...full,email:"other@example.org"})));
  await act(async()=>stale.resolve(Response.json(full)));
  expect(host.querySelector("textarea")?.value).toBe("");
  expect(host.textContent).not.toContain("private draft");
 } finally {vi.useRealTimers()}
});

it('keeps a confirmed nonmember composer available during a later outage',async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json({ready:false})).mockResolvedValueOnce(new Response(null,{status:503}));
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,verifyOnSignIn:true},"Connect API")));
  expect(host.textContent).toBe("Connect API");
  await act(async()=>{window.dispatchEvent(new Event("focus"))});
  expect(host.textContent).toBe("Connect API");
});
it('hides a paid draft during a transient failure, then restores only for the verified owner',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  let next:Response|undefined;
  vi.mocked(serverFetch).mockImplementation(async(_url,opts)=>opts?.method==="POST"?Response.json({prepared:true}):next??Response.json(full));
  const host=document.createElement("div"); document.body.append(host);root=createRoot(host);
  await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"private question"})));
  const change=async(res:Response)=>{next=res;await act(async()=>{window.dispatchEvent(new Event("focus"))})};
  expect(host.querySelector("textarea")?.value).toBe("private question");
  await change(new Response(null,{status:503}));
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).not.toContain("private question");
  await change(Response.json(full));
  expect(host.querySelector("textarea")?.value).toBe("private question");
  for(const partial of [{pending:true},{paid:true,review:false},{review:true}]){
    await change(Response.json({ready:false,...partial}));
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).not.toContain("private question");
    await change(Response.json(full));
    expect(host.querySelector("textarea")?.value).toBe("private question");
  }
  await change(new Response(null,{status:502}));
  await change(Response.json({...full,email:"different@example.org"}));
  expect(host.querySelector("textarea")?.value).toBe("");
});
it.each(['{"done":true,"truncated":true}\n','{"text":"   "}\n{"done":true}\n','{"text":"a"}\n{"done":true}\n{"text":"b"}\n','{"text":"a","done":true}\n'])("rejects malformed or empty stream and keeps the draft %s",async stream=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const sends=vi.fn();
 vi.mocked(serverFetch).mockImplementation(async(_,o)=>{
   if(o?.method!=="POST")return Response.json(full);
   if(JSON.parse(String(o.body)).prepare)return Response.json({prepared:true});
   sends();return new Response(stream,{headers:{"Content-Type":"application/x-ndjson"}});
 });
 const node=document.body.appendChild(document.createElement('div'));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 await act(async()=>node.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
 expect(node.querySelector("textarea")?.value).toBe("Hi");
 expect(node.querySelector("details")).toBeNull();expect(sends).toHaveBeenCalledTimes(1);
});
it("waits for visible Smart Auto text and preserves the whole streamed answer",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let writer!:ReadableStreamDefaultController<Uint8Array>;
 const body=new ReadableStream<Uint8Array>({start(controller){writer=controller}});
 const frame=(data:unknown)=>writer.enqueue(new TextEncoder().encode(JSON.stringify(data)+"\n"));
 vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method!=="POST")return Response.json({...full,canPrepare:false});
   expect(JSON.parse(String(options.body)).model).toBe("openrouter/auto");
   return new Response(body,{headers:{"Content-Type":"application/x-ndjson"}});
 });
 const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 await act(async()=>host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
 const prefix="  \n\t";
 await act(async()=>frame({text:prefix}));
 expect(host.textContent).toContain(t("paidChat.working"));
 await act(async()=>frame({text:"Hello"}));
 expect(host.textContent).not.toContain(t("paidChat.working"));
 expect(host.textContent).toContain(prefix+"Hello");
 await act(async()=>{frame({text:"  "});frame({done:true});writer.close()});
 expect(host.textContent).toContain(prefix+"Hello  ");
 expect(host.querySelector("details")).not.toBeNull();
});
it.each([false,true])("distinguishes a pre-dispatch size rejection from a lost reply (partial=%s)",async partial=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const sends=vi.fn();
 vi.mocked(serverFetch).mockImplementation(async(_,o)=>{
   if(o?.method!=="POST")return Response.json(full);
   if(JSON.parse(String(o.body)).prepare)return Response.json({prepared:true});
   sends();
   return new Response((partial?'{"text":"partial"}\n':'')+'{"error":"too_large"}\n',{headers:{"Content-Type":"application/x-ndjson"}});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 await act(async()=>{node.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))});
 expect(sends).toHaveBeenCalledTimes(1);
 expect(node.querySelector("textarea")?.value).toBe("Hi");
 expect(!!node.querySelector("[data-composer-retry]")).toBe(partial);
 expect(node.textContent?.includes("Quá lớn để gửi")).toBe(!partial);
});
it("requires explicit retry after an interrupted paid text stream even after a model change",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const ids:string[]=[];
 vi.mocked(serverFetch).mockImplementation(async(_,o)=>{
   if(o?.method!=="POST")return Response.json(full);
   const body=JSON.parse(String(o.body));
   if(body.prepare)return Response.json({prepared:true});
   ids.push(body.id);
   return new Response('{"text":"partial"}\n'+(ids.length===1?'':'{"done":true}\n'),{headers:{"Content-Type":"application/x-ndjson"}});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 const enter=()=>act(async()=>{node.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))});
 await enter();
 expect(ids).toHaveLength(1);
 expect(node.querySelector("textarea")?.value).toBe("Hi");
 await act(async()=>node.querySelector<HTMLButtonElement>("[data-guest-model]")!.click());
 await act(async()=>node.querySelector<HTMLButtonElement>('[role=menuitemradio][aria-checked=false]')!.click());
 await enter();
 await act(async()=>{node.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}))});
 expect(ids).toHaveLength(1);
 const retry=node.querySelector<HTMLButtonElement>("[data-composer-retry]")!;
 expect(retry.textContent).toContain("Gửi lại");
 await act(async()=>retry.click());
 expect(new Set(ids).size).toBe(2);
 expect(node.querySelector("[data-composer-retry]")).toBeNull();
 expect(node.querySelector("textarea")?.value).toBe("");
});
it.each(["starter","plus","pro","super","max","ultra"])("uses Smart Auto on %s and shows a single sorted set of shortcuts", async plan=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const models=["aaa/first","openai/gpt-6-luna","openrouter/auto","openai/gpt-6.3-astra","deepseek/deepseek-v4.1-flash-1214","openai/gpt-6-luna"];
 vi.mocked(serverFetch).mockImplementation(async()=>Response.json({...full,plan,models}));
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 const menu=menuFixture();
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,onMenuPlan:menu.onMenuPlan})));
 const picker=node.querySelector<HTMLButtonElement>("[data-guest-model]")!;
 expect(picker.dataset.guestModel).toBe("openrouter/auto");
 expect(menu.current()?.title.toLowerCase()).toBe(plan);
 expect(node.querySelector("header [data-startupbot-plan]")).toBeNull();
 expect(node.textContent).not.toContain("3 lượt");
 expect(node.querySelector("h1")).toBeNull();
 expect(node.querySelector('img[src="/startupbot-icon-192.png"]')).toBeTruthy();
 expect(node.querySelector('textarea[data-composer]')).toBeTruthy();
 await act(async()=>picker.click());
 expect(node.querySelector<HTMLInputElement>("input[type=search]")?.placeholder).toBe("Tìm trong 4 mô hình");
 expect(Array.from(node.querySelectorAll('[role=menuitemradio] bdi'),n=>n.textContent)).toEqual(["Smart Auto","GPT-6.3 Astra","DeepSeek V4.1 Flash 1214","First","GPT-6 Luna"]);
});
it("keeps full exchanges after changing models, starts fresh only for a new chat and reports actual truncation", async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const calls: Array<{history?:{question:string;answer:string}[],model:string}>=[];
 const answer="đ".repeat(650);
 vi.mocked(serverFetch).mockImplementation(async(_,o)=>{
   if(o?.method!=="POST")return Response.json({...full,models:["openrouter/auto","deepseek/deepseek-v4-flash"]});
   const req=JSON.parse(String(o.body));if(req.prepare)return Response.json({prepared:true});
   calls.push(req);
   return new Response(JSON.stringify({text:answer})+"\n"+JSON.stringify({done:true,historyTruncated:calls.length===5})+"\n",{headers:{"Content-Type":"application/x-ndjson"}});
 });
 const node=document.body.appendChild(document.createElement('div'));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true})));
 async function send(i:number) {
   const area=node.querySelector('textarea')!;
   await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,"Q"+i);area.dispatchEvent(new Event("input",{bubbles:true}))});
   await act(async()=>node.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
 }
 for(let i=0;i<4;i++)await send(i);
 await act(async()=>node.querySelector<HTMLButtonElement>("[data-guest-model]")!.click());
 await act(async()=>node.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')[1].click());
 await send(4);
 expect(calls[4]).toMatchObject({model:"deepseek/deepseek-v4-flash",history:Array.from({length:4},(_,i)=>({question:"Q"+i,answer}))});
 expect(node.textContent).toContain("Một số lượt cũ");
 const approve=vi.fn(()=>true);
 vi.stubGlobal("confirm",approve);
 await act(async()=>node.querySelector<HTMLButtonElement>('[aria-label="Cuộc trò chuyện mới"]')!.click());
 expect(approve).toHaveBeenCalledExactlyOnceWith(t("paidChat.confirmNew"));
 await send(5);
 expect(calls[5].history).toBeUndefined();
});
it("preserves a long paste and never switches an explicit choice on refresh without permission",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let active={...full,models:["openrouter/auto","openai/test"]};
 const send=vi.fn();
 vi.mocked(serverFetch).mockImplementation(async(_p,o)=>{
  if(o?.method!=="POST")return Response.json(active);
  const request=JSON.parse(String(o.body));if(!request.prepare)send();
  return Response.json({prepared:true});
 });
 const node=document.body.appendChild(document.createElement('div'));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true})));
 const picker=node.querySelector<HTMLButtonElement>("[data-guest-model]")!;
 await act(async()=>picker.click());
 await act(async()=>node.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')[1].click());
 const area=node.querySelector("textarea")!,long="a".repeat(1045);
 expect(area.hasAttribute("maxlength")).toBe(false);
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,long);area.dispatchEvent(new Event('input',{bubbles:true}))});
 expect(area.value).toBe(long);expect(node.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
 const refresh=()=>act(async()=>{window.dispatchEvent(new Event("focus"))});
 const mountedModel=()=>node.querySelector<HTMLButtonElement>("[data-guest-model]")!.dataset.guestModel;
 const mountedDraft=()=>node.querySelector("textarea")!.value;
 active={...active,models:["openrouter/auto"]};await refresh();
 expect(mountedModel()).toBe("");expect(mountedDraft()).toBe(long);expect(send).not.toHaveBeenCalled();
 active={...active,plan:"pro",ends:active.ends+86400000};await refresh();
 expect(mountedDraft()).toBe("");expect(mountedModel()).toBe("openrouter/auto");
});

it("requires explicit selection when the economy router disappears",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.mocked(serverFetch).mockImplementation(async()=>Response.json({...full,models:["openai/gpt-6.3-astra","openai/gpt-6-luna"],defaultModel:"openai/gpt-6.3-astra"}));
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 expect(node.querySelector("[data-guest-model]")?.getAttribute("data-guest-model")).toBe("");
 expect(node.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
});
it.each(["focus","storage"])("hides prior owner and blocks sends while confirming %s",async event=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let finish!:(v:Response)=>void;
 const pending=new Promise<Response>(resolve=>{finish=resolve});
 let changed=false;
 const submitted=vi.fn();
 vi.mocked(serverFetch).mockImplementation(async(_,opts)=>{
   if(opts?.method==="POST"){
     const body=JSON.parse(String(opts.body));
     if(body.stream)submitted(body);
     return Response.json({prepared:true});
   }
   return changed?pending:Response.json({...full,chatScope:"A"});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"A only"})));
 const oldForm=node.querySelector("form")!;
 expect(node.querySelector("textarea")?.value).toBe("A only");
 changed=true;
 await act(async()=>{window.dispatchEvent(event==="storage"?new StorageEvent("storage",{key:"sb.plan.refresh.v1"}):new Event("focus"))});
 expect(node.querySelector("textarea")).toBeNull();
 expect(node.querySelector("form")).toBeNull();
 expect(node.textContent).not.toContain("A only");
 await act(async()=>{oldForm.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}))});
 expect(submitted).not.toHaveBeenCalled();
 await act(async()=>{finish(Response.json({...full,chatScope:"B"}))});
 expect(node.querySelector("textarea")?.value).toBe("");
});
it("restores the focused multiline draft and caret only after verifying the same owner",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let finish!:(value:Response)=>void;
 const status=new Promise<Response>(resolve=>{finish=resolve});
 let confirming=false;
 vi.mocked(serverFetch).mockImplementation(async(_,opts)=>opts?.method==="POST"
   ?Response.json({prepared:true}):confirming?status:Response.json(full));
 const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"first\nsecond\nthird"})));
 const field=host.querySelector("textarea")!;
 await act(async()=>{field.focus();field.setSelectionRange(3,9,"backward")});
 confirming=true;
 await act(async()=>{window.dispatchEvent(new Event("focus"))});
 expect(host.querySelector("textarea")).toBeNull();
 expect(host.textContent).not.toContain("second");
 const height=vi.spyOn(HTMLTextAreaElement.prototype,"scrollHeight","get").mockReturnValue(104);
 try{
   await act(async()=>{finish(Response.json(full))});
   const restored=host.querySelector("textarea")!;
   expect(document.activeElement).toBe(restored);
   expect(restored.value).toBe("first\nsecond\nthird");
   expect(restored.style.height).toBe("104px");
   expect([restored.selectionStart,restored.selectionEnd,restored.selectionDirection]).toEqual([3,9,"backward"]);
 } finally {height.mockRestore()}
});
it("stops a paid web reply without resending the draft or accepting a late result",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const sent:{signal:AbortSignal;finish:(res:Response)=>void}[]=[];
 vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method!=="POST")return Response.json({...full,chatScope:"A"});
   if(JSON.parse(String(options.body)).prepare)return Response.json({prepared:true});
   return new Promise<Response>(finish=>sent.push({signal:options.signal!,finish}));
 });
 const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"keep this draft"})));
 await act(async()=>host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
 const stop=host.querySelector<HTMLButtonElement>('[data-composer-stop="slot"]')!;
 expect(stop.getAttribute("aria-label")).toBeTruthy();
 await act(async()=>stop.click());
 expect(sent[0].signal.aborted).toBe(true);
 expect(host.querySelector("textarea")?.value).toBe("keep this draft");
 expect(host.querySelector("textarea")?.readOnly).toBe(false);
 await act(async()=>host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
 expect(sent).toHaveLength(1);
 await act(async()=>host.querySelector<HTMLButtonElement>("[data-composer-retry]")!.click());
 expect(sent).toHaveLength(2);
 await act(async()=>sent[0].finish(Response.json({reply:"late response"})));
 expect(host.textContent).not.toContain("late response");
 expect(host.querySelector("textarea")?.readOnly).toBe(true);
 await act(async()=>sent[1].finish(Response.json({reply:"current response"})));
 expect(host.textContent).toContain("current response");
 expect(host.querySelector("[data-composer-stop]")).toBeNull();
});
it("keeps repeat clicks in the send slot from stopping or resubmitting a paid turn",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const requests:AbortSignal[]=[];
 vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method!=="POST")return Response.json({...full,chatScope:"A"});
   if(JSON.parse(String(options.body)).prepare)return Response.json({prepared:true});
   requests.push(options.signal!);
   return new Promise<Response>((_,reject)=>options.signal!.addEventListener("abort",()=>reject(new Error("stop")),{once:true}));
 });
 const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"keep this draft"})));
 const find=(action:string)=>host.querySelector<HTMLButtonElement>("[data-composer-"+action+"]")!;
 const click=(button:HTMLButtonElement,detail:number)=>act(async()=>{
   button.dispatchEvent(new MouseEvent("click",{detail,bubbles:true,cancelable:true}));
 });
 await click(find("send"),1);
 const oldStop=find("stop");
 await click(oldStop,2);
 expect(requests).toHaveLength(1);
 expect(requests[0].aborted).toBe(false);
 await click(oldStop,1);
 expect(requests[0].aborted).toBe(true);
 expect(find("retry")).not.toBe(oldStop);
 expect(find("send").disabled).toBe(true);
 await click(oldStop,2);
 await click(find("retry"),2);
 expect(requests).toHaveLength(1);
 await click(find("retry"),1);
 await click(find("stop"),2);
 expect(requests).toHaveLength(2);
 expect(requests[1].aborted).toBe(false);
});
it.each(["B","return to A"])("drops a stale stream without unlocking or refreshing a newer request for %s",async target=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let owner="A",checks=0;
 const sends:{signal:AbortSignal;body:{text:string;chatScope:string;history?:unknown};finish:(value:Response)=>void}[]=[];
 vi.mocked(serverFetch).mockImplementation(async(_,options)=>{
   if(options?.method!=="POST"){checks++;return Response.json({...full,chatScope:owner})}
   const body=JSON.parse(String(options.body));
   if(body.prepare)return Response.json({prepared:true});
   return new Promise<Response>(finish=>sends.push({body,signal:options.signal!,finish}));
 });
 const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"A only"})));
 const submit=()=>act(async()=>host.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
 const verify=async(scope:string)=>{owner=scope;await act(async()=>{window.dispatchEvent(new Event("focus"))})};
 await submit();
 await verify("A");
 expect(sends[0].signal.aborted).toBe(false);
 expect(host.querySelector("textarea")?.readOnly).toBe(true);
 await verify("B");
 expect(sends[0].signal.aborted).toBe(true);
 expect(host.textContent).not.toContain("A only");
 expect(host.textContent).not.toContain("Đang trả lời");
 expect(host.querySelector<HTMLButtonElement>("[data-guest-model]")!.disabled).toBe(false);
 if(target==="return to A")await verify("A");
 const field=host.querySelector("textarea")!;
 expect(field.value).toBe("");expect(field.readOnly).toBe(false);
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"new question");field.dispatchEvent(new Event("input",{bubbles:true}))});
 await submit();
 expect(sends[1].body).toMatchObject({text:"new question",chatScope:owner});
 expect(sends[1].body.history).toBeUndefined();
 const before=checks;
 await act(async()=>{sends[0].finish(new Response('{"text":"old answer"}\n{"done":true}\n',{headers:{"Content-Type":"application/x-ndjson"}}))});
 expect(checks).toBe(before);
 expect(host.textContent).not.toContain("old answer");
 expect(host.textContent).toContain("new question");expect(field.readOnly).toBe(true);
 await act(async()=>{sends[1].finish(Response.json({reply:"new answer"}))});
 expect(host.textContent).toContain("new answer");expect(field.readOnly).toBe(false);
});

it("keeps the actual routing label out of chat, scoped to the verified plan details",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let owner="owner";
 vi.mocked(serverFetch).mockImplementation(async(path,options)=>{
   if(String(path).endsWith("/provider"))return Response.json({connected:true,provider:"example",model:"Model 2",singleSource:true});
   if(options?.method==="POST")return JSON.parse(String(options.body)).prepare?Response.json({prepared:true}):
    new Response('{"text":"Welcome!"}\n{"done":true,"model":"test/solar-mini-4-5"}\n',{headers:{"Content-Type":"application/x-ndjson"}});
   return Response.json({...full,chatScope:owner,attachments:true,images:true});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 const menu=menuFixture();
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,onMenuPlan:menu.onMenuPlan,draft:"Hi"})));
 await act(async()=>node.querySelector<HTMLButtonElement>('[data-composer-send]')!.click());
 const row=node.querySelector('[aria-live="polite"]')!;
 expect(row.textContent).toContain("Welcome!");
 expect(row.textContent).not.toContain("Solar");
 expect(row.textContent).not.toContain("Smart Auto");
 await act(async()=>menu.open());
 expect(document.querySelector("dialog")!.textContent).toContain("Solar-Mini-4-5");
 expect(document.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')?.checked).toBe(false);
 owner="other";
 await act(async()=>{window.dispatchEvent(new Event("focus"))});
 await act(async()=>menu.open());
 expect(document.querySelector("dialog")!.textContent).not.toContain("Solar");
});

it("reads a document on device, removes it, preserves the paid source and sends bytes only once",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const sent:Record<string,unknown>[]=[];
 let owner="a";
 vi.mocked(serverFetch).mockImplementation(async(_url,opts)=>{
   if(opts?.method==="POST"){
     const body=JSON.parse(String(opts.body));
     if(body.prepare){expect(Object.keys(body).sort()).toEqual(["model","prepare"]);return Response.json({prepared:true})}
     sent.push(body);return Response.json({reply:"47"});
   }
   return Response.json({...full,chatScope:owner,attachments:true,images:true});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Read the CSV"})));
 const pick=async()=>{
   const control=node.querySelector<HTMLInputElement>('input[type=file]')!;
   await act(async()=>node.querySelector<HTMLButtonElement>(`button[aria-label="${t("composer.attachFiles")}"]`)?.click());
   Object.defineProperty(control,"files",{value:[new File(["id,value\nABC,47"],"sales.csv",{type:"text/csv"})],configurable:true});
   await act(async()=>{control.dispatchEvent(new Event("change",{bubbles:true}))});
   await act(async()=>{await vi.dynamicImportSettled()});
 };
 await pick();
 expect(node.textContent).toContain("sales.csv");
 expect(sent).toHaveLength(0);
 await act(async()=>node.querySelector<HTMLButtonElement>('[data-browser-document] button:last-child')!.click());
 expect(node.textContent).not.toContain("sales.csv");
 await pick();
 await act(async()=>node.querySelector<HTMLButtonElement>('[data-composer-send]')!.click());
 expect(sent).toEqual([expect.objectContaining({chatScope:"a",text:"Read the CSV",model:"openrouter/auto",attachments:{documents:["sales.csv\nid,value\nABC,47"],images:[]}})]);
 expect(node.querySelector("[data-browser-document]")).toBeNull();
 await pick();
 owner="b";
 await act(async()=>{window.dispatchEvent(new Event("focus"))});
 expect(node.textContent).not.toContain("sales.csv");
 expect(node.querySelector("textarea")?.value).toBe("");
 expect(sent).toHaveLength(1);
});

it("keeps screen capture inside the original attachment menu and never requests it on open",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.stubGlobal("isSecureContext",true);
 const capture=vi.fn();
 vi.stubGlobal("navigator",Object.create(navigator,{mediaDevices:{value:{getDisplayMedia:capture}}}));
 vi.mocked(serverFetch).mockImplementation(async(_path,opts)=>Response.json(opts?.method==="POST"?{prepared:true}:
   {...full,chatScope:"owner",images:true,imageModels:["openrouter/auto"],attachments:true}));
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true})));
 expect(node.querySelector("form .lucide-scan-line")).toBeNull();
 await act(async()=>node.querySelector<HTMLButtonElement>(`form button[aria-label="${t("common.add")}"]`)!.click());
 expect(Array.from(node.querySelectorAll("[data-composer-menu] [role=menuitem]"),el=>el.getAttribute("data-menu-key"))).toEqual(["attach","screen"]);
 expect(capture).not.toHaveBeenCalled();
 await act(async()=>node.querySelector('[data-composer-menu]')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 expect(node.querySelector(`form button[aria-label="${t("common.add")}"]`)?.getAttribute("aria-expanded")).toBe("false");
 expect(capture).not.toHaveBeenCalled();
});

it("cannot send a paid prompt without the in-progress capture, even using Enter",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 vi.stubGlobal("isSecureContext",true);
 const frame=Promise.withResolvers<MediaStream>();
 const capture=vi.fn(()=>frame.promise);
 vi.stubGlobal("navigator",Object.create(navigator,{mediaDevices:{value:{getDisplayMedia:capture}}}));
 const sent:string[]=[];
 vi.mocked(serverFetch).mockImplementation(async(_path,opts)=>{
   if(opts?.method==="POST"){
     const input=JSON.parse(String(opts.body));
     if(!input.prepare)sent.push(input.id);
     return Response.json({prepared:true});
   }
   return Response.json({...full,chatScope:"screen",images:true,attachments:true});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Read the screenshot"})));
 const send=node.querySelector<HTMLButtonElement>("[data-composer-send]")!;
 expect(send.disabled).toBe(false);
 await act(async()=>node.querySelector<HTMLButtonElement>(`form button[aria-label="${t("common.add")}"]`)!.click());
 await act(async()=>node.querySelector<HTMLButtonElement>('[data-menu-key="screen"]')!.click());
 expect(capture).toHaveBeenCalledOnce();
 expect(send.disabled).toBe(true);
 await act(async()=>{node.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))});
 expect(sent).toEqual([]);
 await act(async()=>node.querySelector<HTMLButtonElement>(`form button[aria-label="${t("common.cancel")}"]`)!.click());
 await act(async()=>{frame.reject(new Error("late frame"));await Promise.resolve()});
 expect(send.disabled).toBe(false);
 expect(node.textContent).not.toContain(t("chat.file.photo"));
 expect(node.querySelector("textarea")?.value).toBe("Read the screenshot");
 expect(sent).toEqual([]);
});

it.each([{pending:true},{review:true},{receiptReview:true},{settling:true},
 {reconciling:true,settling:false,receiptReview:undefined},{reconciling:true,settling:undefined,receiptReview:false},
])("blocks warm-up and paid submissions on %j",async flags=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const posts=vi.fn();
 vi.mocked(serverFetch).mockImplementation(async(_,o)=>{
   if(o?.method==="POST")posts();
   return Response.json({...full,...flags});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 expect(node.querySelector<HTMLButtonElement>("[data-composer-send]")?.disabled).toBe(true);
 await act(async()=>{node.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))});
 expect(posts).not.toHaveBeenCalled();
});
it("does not present a temporary hold as the settled remaining balance",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 let settling=true;
 vi.mocked(serverFetch).mockImplementation(async()=>Response.json({...full,remaining:settling?0.94:82.04,settling,reconciling:settling}));
 await render();
 await act(async()=>document.querySelector<HTMLButtonElement>("[data-startupbot-plan]")!.click());
 const dialog=document.querySelector("dialog")!;
 expect(dialog.textContent).not.toContain("0,94%");
 expect(dialog.querySelector("progress")!.hasAttribute("value")).toBe(false);
 settling=false;
 await act(async()=>{window.dispatchEvent(new Event("focus"))});
 await act(async()=>document.querySelector<HTMLButtonElement>("[data-startupbot-plan]")!.click());
 expect(document.querySelector("dialog")!.textContent).toContain("82,04%");
});

it.each([
  ["plus", undefined, "periodEnd"], ["plus", true, "autoRenew"], ["pro", false, "noRenewal"],
] as const)("uses only explicit renewal status for %s %s", async (plan,autoRenew,label) => {
  vi.mocked(serverFetch).mockImplementation(async()=>Response.json({...full,plan,autoRenew}));
  await render();
  const button=document.querySelector<HTMLButtonElement>("[data-startupbot-plan]")!;
  expect(button.textContent).toBe(plan==="plus"?"Plus":"Pro");
  await act(async()=>button.click());
  expect(document.querySelector("dialog")?.textContent).toContain(t(`settings.plan.${label}`));
});

it("keeps a previous delivery unconfirmed when an explicit retry is rejected for size", async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const ids:string[]=[];
 vi.mocked(serverFetch).mockImplementation(async(_,o)=>{
   if(o?.method!=="POST")return Response.json(full);
   const body=JSON.parse(String(o.body));
   if(body.prepare)return Response.json({prepared:true});
   ids.push(body.id);
   return new Response(ids.length===1?'{"text":"partial"}\n':'{"error":"too_large"}\n',
     {headers:{"Content-Type":"application/x-ndjson"}});
 });
 const node=document.body.appendChild(document.createElement("div"));root=createRoot(node);
 await act(async()=>root.render(createElement(StartupBotPlan,{home:true,draft:"Hi"})));
 const enter=()=>act(async()=>{node.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))});
 await enter();
 await act(async()=>node.querySelector<HTMLButtonElement>("[data-composer-retry]")!.click());
 expect(node.textContent).toContain(t("error.plain.tooLarge"));
 await enter();
 expect(ids).toHaveLength(2);
 expect(node.querySelector("[data-composer-retry]")).not.toBeNull();
 expect(node.querySelector("textarea")?.value).toBe("Hi");
});
