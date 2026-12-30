// @vitest-environment happy-dom
import { randomUuid } from "@/lib/random-uuid";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { api } from "@/state/api";
import { BrowserAccountHistory } from "./BrowserAccountHistory";

const profile = vi.hoisted(() => ({email:"one@example.test"}));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: (select: (state: unknown) => unknown) => select({config:{accountHistory:true,profile}}),
}));
vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("preserves a draft through polling failure, refresh and pagination, but isolates another account", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  setLocale("en");
  const thread = randomUuid();
  const id = randomUuid();
  const line = { id, role:"user", text:"latest", at:10 };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = () => act(async () => root.render(createElement(BrowserAccountHistory)));
  const reply = () => host.querySelector("textarea");
  const click = async (name:string) => {
    const button = Array.from(host.querySelectorAll("button")).find(b=>b.textContent?.includes(name));
    expect(button).toBeDefined();
    await act(async()=>button!.click());
  };
  const mock = vi.mocked(api);
  mock.mockImplementation(async path => path.includes("before=") ? {messages:[{...line,text:"earlier"}]} :
    path.includes("thread=") ? {messages:[line],before:id} : {threads:[{id:thread,title:"Project notes",updated:10}]});
  try {
    await render();
    await click("Conversations");
    await click("Project notes");
    await act(async()=>{
      const box=reply()!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(box,"Unsent text");
      box.dispatchEvent(new Event("input",{bubbles:true}));
    });
    expect(reply()?.value).toBe("Unsent text");
    mock.mockRejectedValueOnce(new Error("offline"));
    await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    await click("Refresh");
    expect(reply()?.value).toBe("Unsent text");
    await click("Load earlier messages");
    expect(host.textContent).toContain("earlier");
    expect(reply()).toBeNull();
    await click("Refresh");
    expect(reply()?.value).toBe("Unsent text");
    profile.email="two@example.test";
    await render();
    await click("Conversations");
    await click("Project notes");
    expect(reply()?.value).toBe("");
    expect(mock.mock.calls.every(([,init])=>!init?.method)).toBe(true);
  } finally {
    await act(async()=>root.unmount());
    profile.email="one@example.test";
    mock.mockReset();
  }
});
