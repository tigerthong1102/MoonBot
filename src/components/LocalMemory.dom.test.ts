// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadLocale, setLocale, t } from "@/lib/i18n";
import { LocalMemory, type MemoryNote } from "./LocalMemory";
import { BrowserTwin } from "./BrowserTwin";
import { api, ApiError } from "@/state/api";
import { deleteWithTwinSources, forPrivateTurn, listMemory, MemoryUnavailable } from "@/lib/local-memory";
import { watchReferencePermission } from "@/lib/browser-reference-permission";

const { add, remove } = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn() }));
vi.mock("@/state/api", async load => ({ ...await load<object>(), api: vi.fn() }));
vi.mock("@/lib/browser-reference-permission", () => ({ watchReferencePermission: vi.fn() }));
vi.mock("@/lib/local-memory", () => ({
  MemoryUnavailable: class extends Error {},
  deleteWithTwinSources: vi.fn(),
  forPrivateTurn: vi.fn(async()=>undefined),
  referencesStillSaved: vi.fn(async()=>true),
  memoryOwner: async () => "test-owner",
  listMemory: vi.fn(async () => ({ items: [{ id: "item", kind: "skill", bytes: 2, name: "sample.md" }], used: 2, limit: 2e9, epoch:"initial" })),
  addMemory: add, removeMemory: remove,
}));
vi.mock("@/lib/browser-chat-files", () => ({ readMemoryText: async (file:File) => file.name }));

afterEach(() => { setLocale("en"); vi.clearAllMocks(); });

async function withMemory(check: (host:HTMLElement, editing:ReturnType<typeof vi.fn>)=>Promise<void>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const editing = vi.fn();
  try {
    await act(async () => root.render(createElement(LocalMemory, { expanded: true, onEditingChange: editing })));
    await check(host,editing);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}
const button = (host:HTMLElement,label:string) => [...host.querySelectorAll("button")].find(element => element.textContent === label)!;

const webProfile = {version:"v1", temporary:false, selection:{instanceId:"demo",model:"fixture"},
  twin:{id:"t1",name:"Twin",style:"",paused:false,lessons:[{id:"l1",question:"Giá Pro?",answer:"299"}]}};

it("uses the owner's sources even before the list has finished opening",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const localMemory=[{scope:"twin",name:"hours.md",kind:"document",text:"We close at six."}] as const;
  vi.mocked(listMemory).mockImplementationOnce(()=>new Promise(()=>{}));
  vi.mocked(forPrivateTurn).mockResolvedValueOnce([...localMemory]);
  vi.mocked(api).mockResolvedValueOnce(webProfile)
    .mockResolvedValueOnce({version:"v1",paused:false,allowReferences:true})
    .mockResolvedValueOnce({draft:"Six."});
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const input=host.querySelector("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"Closing time?");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("settings.aiTwin.generateDraft")).click());
    expect(JSON.parse(String(vi.mocked(api).mock.calls[2][1]?.body)).localMemory).toEqual(localMemory);
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it.each(["same","recreated","paused"])("keeps a legacy tab’s note bound to its original Twin (%s)",async change=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const legacy={...webProfile,twin:{...webProfile.twin,id:undefined,lessons:[]}};
  const current={...webProfile,version:"v2",twin:{...webProfile.twin,id:change==="recreated"?"other":legacy.version,paused:change==="paused"}};
  vi.mocked(api).mockResolvedValueOnce(legacy)
    .mockResolvedValueOnce({version:current.version,paused:false})
    .mockResolvedValueOnce(current);
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const note=host.querySelector<HTMLTextAreaElement>("textarea[aria-label]")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(note,"Tuesday hours");
      note.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("common.save")).click());
    if(change==="same"){
      expect(add).toHaveBeenCalledExactlyOnceWith("test-owner",expect.objectContaining({text:"Tuesday hours",scope:"twin"}),undefined,"initial");
      expect(host.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value).toBe("");
    }else{
      expect(add).not.toHaveBeenCalled();
      expect(host.textContent).toContain(t("settings.aiTwin.conflict"));
      expect(host.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value).toBe("Tuesday hours");
    }
  }finally{await act(async()=>root.unmount());host.remove();}
});

it("never adopts a refreshed revision under an editor opened during a note save",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  let finish!:(value:unknown)=>void;
  const response=new Promise(resolve=>{finish=resolve;});
  const fresh={...webProfile,version:"v2",allowReferences:true,twin:{...webProfile.twin,lessons:[{...webProfile.twin.lessons[0],question:"Price now?",answer:"399"}]}};
  vi.mocked(api).mockResolvedValueOnce(webProfile).mockResolvedValueOnce({version:"v2",paused:false})
    .mockImplementationOnce(()=>response).mockRejectedValueOnce(new ApiError("twin_changed",409,{error:"twin_changed"}))
    .mockResolvedValueOnce(fresh);
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const note=host.querySelector<HTMLTextAreaElement>("textarea[aria-label]")!;
    const sample=host.querySelector("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(sample,"Can I get the price?");
      sample.dispatchEvent(new Event("input",{bubbles:true}));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(note,"hours");
      note.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("common.save")).click());
    expect(api).toHaveBeenCalledTimes(3);
    await act(async()=>button(host,t("settings.aiTwin.editLesson")).click());
    const answer=host.querySelector<HTMLTextAreaElement>("textarea[name=answer]")!;
    await act(async()=>{
      answer.value="299 plus VAT";
      answer.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>finish(fresh));
    await act(async()=>button(host,t("settings.aiTwin.saveLesson")).click());
    expect(JSON.parse(String(vi.mocked(api).mock.calls[3][1]?.body))).toMatchObject({version:"v1",answer:"299 plus VAT"});
    expect(host.textContent).toContain(t("settings.aiTwin.conflict"));
    expect(answer.value).toBe("299 plus VAT");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("399");
    expect(document.activeElement).toBe(host.querySelector('[role="alert"]'));
    expect(button(host,t("settings.aiTwin.saveLesson")).disabled).toBe(true);
    await act(async()=>vi.mocked(watchReferencePermission).mock.calls[0][0](false));
    await act(async()=>button(host,t("planUsage.refresh")).click());
    expect(host.textContent).toContain(t("localMemory.disabled"));
    expect(answer.value).toBe("299 plus VAT");
    expect(host.querySelector<HTMLInputElement>("input[name=question]")?.value).toBe("Price now?");
    expect(api).toHaveBeenCalledTimes(5);
    vi.mocked(api).mockResolvedValueOnce({...fresh,version:"v3"});
    await act(async()=>button(host,t("settings.aiTwin.saveLesson")).click());
    expect(JSON.parse(String(vi.mocked(api).mock.calls[5][1]?.body))).toMatchObject({version:"v2",answer:"299 plus VAT",question:"Price now?"});
    expect(host.querySelector("textarea")?.value).toBe("Can I get the price?");
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("offers a private draft for editing without saving or calling the provider again",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  vi.mocked(api).mockResolvedValueOnce(webProfile)
    .mockResolvedValueOnce({version:"v1",paused:false,allowReferences:true})
    .mockResolvedValueOnce({draft:"Monday at nine."});
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const input=host.querySelector("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"When do\nwe open?");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("settings.aiTwin.generateDraft")).click());
    await act(async()=>button(host,t("settings.aiTwin.addLesson")).click());
    expect(host.querySelector<HTMLInputElement>("[name=question]")?.value).toBe("When do we open?");
    const answer=host.querySelector<HTMLTextAreaElement>("[name=answer]")!;
    expect(answer.value).toBe("Monday at nine.");
    expect(document.activeElement).toBe(answer);
    expect(vi.mocked(api).mock.calls.filter(([,options])=>options?.body)).toHaveLength(1);
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("reopens the current profile after cancelling a conflicting edit",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const latest={...webProfile,version:"v2",twin:{...webProfile.twin,name:"New name",style:"New style"}};
  vi.mocked(api).mockResolvedValueOnce(webProfile)
    .mockRejectedValueOnce(new ApiError("twin_changed",409,{error:"twin_changed"}))
    .mockResolvedValueOnce(latest).mockResolvedValueOnce(latest)
    .mockResolvedValueOnce({...latest,version:"v3"});
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const edit=async()=>{await act(async()=>button(host,t("settings.aiTwin.edit")).click());};
    const style=()=>host.querySelector<HTMLTextAreaElement>("textarea[name=style]")!;
    const save=async()=>{await act(async()=>{style().form!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));});};
    await edit();
    style().value="Unsaved draft";
    await save();
    expect(style().value).toBe("Unsaved draft");
    expect(host.textContent).toContain(t("settings.aiTwin.conflict"));
    await act(async()=>button(host,t("common.cancel")).click());
    expect(host.textContent).toContain("New name");
    await edit();
    expect(style().value).toBe("New style");
    style().value="Agreed style";
    await save();
    const writes=vi.mocked(api).mock.calls.filter(([,options])=>options?.body);
    expect(writes).toHaveLength(2);
    expect(JSON.parse(String(writes[1][1]?.body))).toMatchObject({version:"v2",name:"New name",style:"Agreed style"});
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("keeps edited style on an unrelated lesson conflict and waits for the owner to resubmit",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  vi.mocked(api).mockResolvedValueOnce(webProfile)
    .mockRejectedValueOnce(new ApiError("twin_changed",409,{error:"twin_changed"}))
    .mockResolvedValueOnce({...webProfile,version:"v2",twin:{...webProfile.twin,lessons:[]}})
    .mockResolvedValueOnce({...webProfile,version:"v3"});
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    await act(async()=>button(host,t("settings.aiTwin.edit")).click());
    const style=host.querySelector<HTMLTextAreaElement>("textarea[name=style]")!;
    style.value="Use my exact words";
    const save=()=>style.form!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
    await act(async()=>{save();});
    expect(style.value).toBe("Use my exact words");
    expect(api).toHaveBeenCalledTimes(3);
    expect(button(host,t("planUsage.refresh")).disabled).toBe(true);
    await act(async()=>{save();});
    expect(JSON.parse(String(vi.mocked(api).mock.calls[3][1]?.body))).toMatchObject({style:style.value,version:"v2"});
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("checks the current version before lookup and drops withdrawn answers from other tabs",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  vi.mocked(api).mockResolvedValueOnce(webProfile).mockResolvedValueOnce(webProfile)
    .mockResolvedValueOnce({...webProfile,version:"v2",twin:{...webProfile.twin,paused:true,lessons:[]}});
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const input=host.querySelector("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"GIÁ   PRO");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("settings.aiTwin.lookupLesson")).click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("299");
    await act(async()=>{window.dispatchEvent(new Event("blur"));});
    expect(host.querySelector('[role="status"]')).toBeNull();
    await act(async()=>button(host,t("settings.aiTwin.lookupLesson")).click());
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).toContain(t("settings.aiTwin.conflict"));
    expect(host.textContent).not.toContain("299");
    expect(vi.mocked(api).mock.calls.every(([,request])=>!request?.body)).toBe(true);
    expect(forPrivateTurn).not.toHaveBeenCalled();
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("shows a local excerpt on a miss without sending the question to a provider",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  vi.mocked(api).mockResolvedValueOnce(webProfile).mockResolvedValueOnce(webProfile);
  vi.mocked(forPrivateTurn).mockResolvedValueOnce([{scope:"twin",name:"plan.txt",kind:"document",text:"Plan 2 ships Friday"}]);
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const input=host.querySelector("textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"Plan 2?");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("settings.aiTwin.lookupLesson")).click());
    expect(host.querySelector("blockquote")?.textContent).toBe("Plan 2 ships Friday");
    expect(forPrivateTurn).toHaveBeenCalledWith("twin","Plan 2?",expect.any(Function),true);
    expect(vi.mocked(api).mock.calls.every(([,request])=>!request?.body)).toBe(true);
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("preserves an unsaved lesson after a concurrent profile edit without silently resubmitting",async()=>{
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  vi.mocked(api).mockResolvedValueOnce(webProfile)
    .mockRejectedValueOnce(new ApiError("twin_changed",409,{error:"twin_changed"}))
    .mockResolvedValueOnce({...webProfile,version:"v2",twin:{...webProfile.twin,name:"Latest"}})
    .mockResolvedValueOnce({...webProfile,version:"v3"});
  try {
    await act(async()=>root.render(createElement(BrowserTwin)));
    const question=host.querySelector<HTMLInputElement>("input[name=question]")!;
    await act(async()=>{
      question.value="Ships?";
      question.form!.querySelector("textarea")!.value="Friday";
      question.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button(host,t("settings.aiTwin.saveLesson")).click());
    expect(host.textContent).toContain("Latest");
    expect(host.querySelector<HTMLInputElement>("input[name=question]")?.value).toBe("Ships?");
    expect(api).toHaveBeenCalledTimes(3);
    await act(async()=>button(host,t("settings.aiTwin.saveLesson")).click());
    expect(JSON.parse(String(vi.mocked(api).mock.calls[3][1]?.body))).toMatchObject({version:"v2",question:"Ships?",answer:"Friday"});
    expect(host.querySelector<HTMLInputElement>("input[name=question]")?.value).toBe("");
  } finally { await act(async()=>root.unmount());host.remove(); }
});

it("explains unavailable storage outside the collapsed panel and lets the owner retry", async () => {
  vi.mocked(listMemory).mockRejectedValueOnce(new DOMException("Storage blocked", "SecurityError"));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(LocalMemory, {})));
    const warning = host.querySelector('[role="alert"]')!;
    expect(warning.textContent).toContain(t("localMemory.unavailable"));
    expect(warning.closest("details")).toBeNull();
    await act(async () => button(host, t("common.tryAgain")).click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("details progress")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps one storage alert after a refused delete and clears it on retry", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.mocked(api).mockResolvedValueOnce({
    version:"v1", temporary:false, selection:{instanceId:"example",model:"model"},
    twin:{name:"Twin",style:"",paused:false,lessons:[]},
  });
  vi.mocked(listMemory).mockRejectedValueOnce(new Error("blocked")).mockRejectedValueOnce(new Error("blocked"));
  vi.mocked(deleteWithTwinSources).mockRejectedValueOnce(new MemoryUnavailable());
  try {
    await act(async () => root.render(createElement(BrowserTwin)));
    await act(async () => button(host,t("settings.aiTwin.delete")).click());
    await act(async () => button(host,t("settings.aiTwin.delete")).click());
    expect(host.textContent!.split(t("localMemory.unavailable"))).toHaveLength(2);
    await act(async () => button(host,t("common.tryAgain")).click());
    expect(host.textContent).not.toContain(t("localMemory.unavailable"));
    expect(host.querySelector("details progress")).not.toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["deleted","paused"])("keeps an unsaved lesson recoverable when another tab %s the Twin", async change => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const twin = {name:"Twin",style:"",paused:false,lessons:[]};
  const view = {version:"v1",temporary:false,selection:{instanceId:"example",model:"model"},twin};
  vi.mocked(api).mockResolvedValueOnce(view)
    .mockRejectedValueOnce(new ApiError("twin_changed",409,{error:"twin_changed"}))
    .mockResolvedValueOnce({...view,version:"v2",twin:change==="deleted"?null:{...twin,paused:true}});
  try {
    await act(async () => root.render(createElement(BrowserTwin)));
    const question = host.querySelector<HTMLInputElement>("input[name=question]")!;
    const form = question.form!;
    await act(async () => {
      question.value = "What day?";
      form.querySelector<HTMLTextAreaElement>("textarea[name=answer]")!.value = "Monday";
      question.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async () => { form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); });
    expect(host.textContent).toContain(t("settings.aiTwin.conflict"));
    expect(button(host,t("planUsage.refresh")).disabled).toBe(true);
    expect(question.value).toBe("What day?");
    await act(async () => button(form,t("common.cancel")).click());
    await act(async () => button(host,t("planUsage.refresh")).click());
    expect(button(host,t(change==="deleted"?"settings.aiTwin.create":"settings.aiTwin.resume")).disabled).toBe(false);
    expect(api).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([true, false])("keeps the sharing notice current in the profile form (existing: %s)", async existing => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.mocked(api).mockResolvedValueOnce({
    version: "v1", temporary: false, allowReferences: false,
    selection: { instanceId: "example", model: "model" },
    twin: existing ? { name: "Twin", style: "", paused: false, lessons: [] } : null,
  });
  try {
    await act(async () => root.render(createElement(BrowserTwin)));
    const update = vi.mocked(watchReferencePermission).mock.calls[0]![0];
    await act(async () => button(host, t(existing ? "settings.aiTwin.edit" : "settings.aiTwin.create")).click());
    expect(host.textContent).toContain(t("localMemory.disabled"));
    expect(host.textContent).not.toContain(t("localMemory.twinSharing"));
    const style = host.querySelector<HTMLTextAreaElement>("textarea[name=style]")!;
    style.value = "Keep my style";
    await act(async () => update(true));
    expect(host.textContent).toContain(t("localMemory.twinSharing"));
    await act(async () => update(false));
    expect(host.textContent).toContain(t("localMemory.disabled"));
    expect(host.textContent).not.toContain(t("localMemory.twinSharing"));
    expect(host.querySelector<HTMLTextAreaElement>("textarea[name=style]")!.value).toBe("Keep my style");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["localMemory.ken", "localMemory.personal"] as const)("discloses matching document excerpts only when %s sharing is enabled", async tab => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (allowReferences: boolean) => act(async () => root.render(createElement(LocalMemory, { expanded: true, allowReferences })));
  const excerpts = "relevant document excerpts";
  try {
    await render(true);
    expect(host.textContent).not.toContain(excerpts);
    await act(async () => button(host, t(tab)).click());
    expect(host.textContent).toContain(excerpts);
    expect(host.textContent).toContain("even without a match");
    await render(false);
    expect(host.textContent).toContain(t("localMemory.disabled"));
    expect(host.textContent).not.toContain(excerpts);
    expect(host.textContent).not.toContain(t("localMemory.sharing"));
    await render(true);
    expect(host.textContent).toContain(excerpts);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("updates the sharing disclosure without closing the editor or losing the unsaved note", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (allowReferences: boolean) => act(async () => root.render(createElement(LocalMemory, { expanded: true, allowReferences })));
  try {
    await render(true);
    const input = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input, "Keep this note");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render(false);
    expect(host.textContent).toContain(t("localMemory.disabled"));
    expect(host.textContent).not.toContain(t("localMemory.twinSharing"));
    expect(host.querySelector("textarea")?.value).toBe("Keep this note");
    await render(true);
    expect(host.textContent).toContain(t("localMemory.twinSharing"));
    expect(host.querySelector("textarea")).toBe(input);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("restores an unsaved note after revalidation only within its owner and Twin profile", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ref: {current:MemoryNote | undefined} = {current:undefined};
  const render = async (key:string,profile:string) => act(async () => {
    root.render(createElement(LocalMemory, {key, profile, note:ref, expanded:true}));
  });
  try {
    await render("initial","one");
    await act(async () => button(host,"Ken CEO").click());
    await act(async () => {
      const input=host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"unsubmitted note");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await render("visible","one");
    expect(host.querySelector("textarea")?.value).toBe("unsubmitted note");
    expect(button(host,"Ken CEO").getAttribute("aria-pressed")).toBe("true");
    const original = ref.current!;
    ref.current = {...original,owner:"another-user"};
    await render("owner","one");
    expect(host.querySelector("textarea")?.value).toBe("");
    expect(ref.current).toBeUndefined();
    ref.current = original;
    await render("profile","two");
    expect(host.querySelector("textarea")?.value).toBe("");
    expect(ref.current).toBeUndefined();
    expect(add).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("localizes labels and privacy copy, keeps Skill unchanged and offers direct paste", async () => {
  expect(await loadLocale("fr")).toBe("fr");
  await withMemory(async (host,editing) => {
    expect(host.textContent).toContain("Mémoire");
    expect(host.textContent).toContain(t("localMemory.twinSharing"));
    expect(host.querySelector('input[type="checkbox"]')?.parentElement?.textContent).toContain("Skill · SKILL.md");
    expect(button(host, "Coller du texte")).toBeUndefined();
    expect(button(host,t("common.save"))).toBeUndefined();
    const ken=button(host,"Ken CEO");
    ken.focus();
    await act(async () => ken.click());
    expect(document.activeElement).toBe(ken);
    expect(host.textContent).toContain(t("localMemory.sharing"));
    const input=host.querySelector("textarea")!;
    expect(input.getAttribute("aria-label")).toBe("Coller du texte");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"Test");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    expect(editing).toHaveBeenLastCalledWith(true);
    expect(button(host,"AI Twin").disabled).toBe(true);
    expect(add).not.toHaveBeenCalled();
    await act(async () => button(host,t("common.save")).click());
    expect(add).toHaveBeenCalledWith("test-owner",expect.objectContaining({scope:"ken",text:"Test"}));
    expect(editing).toHaveBeenLastCalledWith(false);
    expect(t("localMemory.draft", { provider: "Test AI" })).toContain("Test AI reçoit");
    expect(t("localMemory.delete")).not.toContain("Export each source");
  });
});

it("focuses Cancel on destructive actions and links each preview to its disclosure", async () => {
  await withMemory(async host=>{
    const id=host.querySelector("[aria-expanded]")!.getAttribute("aria-controls");
    expect(document.getElementById(id!)?.hidden).toBe(true);
    const del=button(host,t("common.delete"));
    del.focus();
    await act(async ()=>del.click());
    expect(document.activeElement).toBe(button(host,t("common.cancel")));
    await act(async ()=>(document.activeElement as HTMLElement).click());
    expect(remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button(host,t("common.delete")));
    expect(document.getElementById(del.getAttribute("aria-describedby")!)?.textContent).toBe("sample.md");
    await act(async ()=>del.click());
    await act(async ()=>{document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));});
    expect(document.activeElement).toBe(del);
    expect(remove).not.toHaveBeenCalled();
  });
});

it("saves valid files after an error and only retries failed files as the chosen kind", async () => {
  await withMemory(async host=>{
    const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async ()=>host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    add.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("read"));
    Object.defineProperty(input,"files",{value:["a","b","c"].map(name=>new File([name],name+".md"))});
    await act(async ()=>{input.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(host.querySelector("[role=alert]")?.textContent).toContain("b.md");
    await act(async ()=>button(host,t("common.tryAgain")).click());
    expect(add.mock.calls.map(args=>args[1].name)).toEqual(["a.md","b.md","c.md","b.md"]);
    expect(add.mock.calls.every(args=>args[1].kind==="skill")).toBe(true);
    expect(host.querySelector("[role=alert]")).toBeNull();
  });
});

it("discards a batch selected before erasure without offering a retry on a new Twin",async()=>{
  await withMemory(async host=>{
    const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;
    add.mockRejectedValueOnce(Error("erased"));
    Object.defineProperty(input,"files",{value:["a","b"].map(name=>new File([name],name+".md"))});
    await act(async()=>{input.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith("test-owner",expect.objectContaining({name:"a.md"}),undefined,"initial");
    expect(button(host,t("common.tryAgain"))).toBeUndefined();
    expect(host.querySelector<HTMLInputElement>('input[type="file"]')?.disabled).toBe(false);
  });
});

it("rejects a lesson backup as a memory document",async()=>{
  await withMemory(async host=>{
    const upload=host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const data=JSON.stringify({version:1,name:"Test",lessons:[{question:"Hello",answer:"Private"}]});
    Object.defineProperty(upload,"files",{value:[new File([data],"startupbot-twin.json",{type:"application/json"})]});
    await act(async ()=>{ upload.dispatchEvent(new Event("change",{bubbles:true})); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(t("chat.file.unsupported"));
    expect(add).not.toHaveBeenCalled();
  });
});
