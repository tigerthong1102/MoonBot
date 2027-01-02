// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale, t } from "@/lib/i18n";
import { bindBrowserSession, browserStorageOwner, enterGuestMode, serverFetch } from "@/lib/relay-server";
import { takeGuestDraft } from "@/lib/browser-guest";
import { GuestChat } from "./GuestChat";
import { ConnectModel } from "./BrowserAccount";
import providers from "../../shared/browser-providers.json";

vi.mock("@/lib/account-human-check", () => ({ checkHuman: async () => "test-proof" }));
vi.mock("@/lib/relay-server", async load => {
  const relay = await load<typeof import("@/lib/relay-server")>();
  return { ...relay, bindBrowserSession: vi.fn(relay.bindBrowserSession) };
});
vi.mock("./BrowserProfileMenu", () => ({ default: ({openSettings}: {openSettings: () => void}) =>
  createElement("button", {"data-profile-settings":"", onClick:openSettings}) }));
vi.mock("./BrowserCompanySettings", () => ({ AccountCompanySettings: () =>
  createElement("form", {"data-profile-editor":""}) }));
vi.mock("./BrowserDownloads", () => ({ BrowserDownloads: () => null, DesktopInstallers: () => null }));
vi.mock("./BrowserLanguage", () => ({ BrowserLanguage: () => null }));

const session = {
  kind: "session", id: "session-1", via: "cookie", label: "StartupBot",
  expiresAt: Date.now() + 60000, environmentId: "fixture", scopes: ["client"],
};
const address = "person@example.test";
const start = "/api/web/start", approve = "/api/web/approve", poll = "/api/web/poll", probe = "/api/auth/session";
let root: ReturnType<typeof createRoot>;

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  bindBrowserSession("");
  vi.clearAllMocks();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

it.each(["invitation", "email"])("discloses invitation sharing, clears it on address change and keeps the email flow in the app (%s first)", async first => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  enterGuestMode();
  history.replaceState(null, "", "/sign-in");
  const started = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/web/featured-model") return Response.json({});
    if (url === start) { started(JSON.parse(String(init.body))); return Response.json({code:"ABCDE00000"}); }
    if (url === approve) return JSON.parse(String(init.body)).method === "confirm"
      ? new Response(null, { status: 410 }) : Response.json({sent:true});
    throw Error("Unexpected call");
  });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat)));
  function enter(name:string,value:string) {
    const el=host.querySelector<HTMLInputElement>("input[name="+name+"]")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(el,value);
      el.dispatchEvent(new Event("input",{bubbles:true}));
    });
  }
  const click = async (text:string) => {
    const button=Array.from(host.querySelectorAll("button")).find(b=>b.textContent===text)!;
    await act(async()=>button.click());
  };
  if (first === "invitation") {
    enter("invitation","A123456780");
    for (let n=1; n<=address.length; n++) enter("email",address.slice(0,n));
    act(() => host.querySelector<HTMLInputElement>("input[name=email]")!.dispatchEvent(new FocusEvent("focusout",{bubbles:true})));
  } else {
    enter("email",address);
    enter("invitation","A123456780");
  }
  expect(host.querySelector<HTMLInputElement>("input[name=invitation]")!.value).toBe("A123456780");
  expect(host.textContent).toContain("masked email");
  await act(async()=>host.querySelector("form")!.requestSubmit());
  expect(started).not.toHaveBeenCalled();
  enter("email","changed@example.test");
  expect(host.querySelector<HTMLInputElement>("input[name=invitation]")!.value).toBe("");
  expect(host.textContent).not.toContain("masked email");
  enter("email",address);
  enter("invitation","B123456780");
  await click(t("mobileChat.code"));
  expect(started).toHaveBeenCalledExactlyOnceWith({email:address,ref:"B123456780"});
  expect(host.querySelector("input[name=otp]")).toBeTruthy();
  enter("otp","12345678");
  await act(async()=>host.querySelector("form")!.requestSubmit());
  expect(host.querySelector<HTMLInputElement>("input[name=invitation]")!.value).toBe("");
  expect(host.textContent).not.toContain("masked email");
});

async function startSignIn(read: () => Response | Promise<Response>, firstPending = false, receipt: object = {ok:true, sessionId: session.id}, lost = false, expectedId?: string, path = "/sign-in", pendingDraft?: string, conflictAt?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/web/featured-model") return Response.json({});
    paths.push(path);
    if (path === conflictAt) return Response.json({error:"Workspace changed"}, {status:409, headers:{"x-startupbot-workspace-changed":"1"}});
    if (path === start) return Response.json({code: "ABCDE00000", sessionId: expectedId});
    if (path === approve) {
      if (lost) throw Error("lost response");
      return Response.json({ approved:true });
    }
    if (path === poll) {
      if (firstPending) {
        firstPending = false;
        return Response.json({pending:true}, {status:202});
      }
      return receipt instanceof Response ? receipt : Response.json(receipt);
    }
    if (path === probe) return read();
    throw Error("Unexpected request");
  });
  setLocale("en");
  enterGuestMode();
  history.replaceState(null, "", pendingDraft ? "/" : path);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat)));
  if (pendingDraft) {
    typeDraft(host, pendingDraft);
    await navigateToHash(path.split("#")[1]);
  }
  const input = host.querySelector<HTMLInputElement>('input[type="email"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, address.toUpperCase());
    input.dispatchEvent(new Event("input", { bubbles:true }));
  });
  await act(async () => host.querySelector("form")!.requestSubmit());
  expect(paths).toEqual([]);
  expect(host.textContent).not.toContain(t("native.accountChat.deviceMatch"));
  expect(host.querySelector('input[name="password"]')?.getAttribute("type")).toBe("password");
  host.querySelector<HTMLInputElement>('input[name="password"]')!.value = "test only";
  const signIn = () => act(async () => { host.querySelector("form")!.requestSubmit(); });
  return { host, signIn, paths };
}

function typeDraft(host: HTMLElement, text: string) {
  const field = host.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function navigateToHash(hash: string) {
  await act(async () => {
    const changed = new Promise(resolve => window.addEventListener("hashchange", resolve, { once: true }));
    location.hash = hash;
    await changed;
  });
}

it("keeps an unsent draft across a signed-in shop link without sending it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => Response.json({}));
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  localStorage.setItem("startupbot.web.session", session.id);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const renderGuest = (key: string) => act(async () => root.render(createElement(GuestChat, { account: session, key })));
  await renderGuest("before");
  typeDraft(host, "Pending shop question");
  await navigateToHash("counter-pos");
  expect(reload).toHaveBeenCalledOnce();
  history.replaceState(null, "", "/");
  await renderGuest("returned");
  expect(host.querySelector("textarea")!.value).toBe("Pending shop question");
  await renderGuest("second");
  expect(host.querySelector("textarea")!.value).toBe("");
});

it.each([start, approve, poll])("preserves the billing choice when a temporary session appears at %s", async step => {
  const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
  const {signIn, paths} = await startSignIn(() => Response.json(session), false, {}, false, session.id,
    "/sign-in?billing=pro&lang=vi&entry=web", undefined, step);
  await signIn();
  const stages = [start, approve, poll];
  expect(paths).toEqual(stages.slice(0, stages.indexOf(step) + 1));
  expect(replace).toHaveBeenCalledExactlyOnceWith(location.origin + "/billing?lang=vi&plan=pro&entry=web");
});

it.each(["pro", "invoices"])("returns to the selected billing screen after sign-in for %s", async section => {
  const replace = vi.spyOn(location, "replace").mockImplementation(() => {});
  const {host, signIn} = await startSignIn(() => Response.json({...session, email:address, webConnected:false}), false,
    {ok:true,sessionId:session.id}, false, session.id, "/sign-in?billing=" + section + "&lang=en");
  expect(host.querySelector("dialog [data-provider-grid]")).toBeNull();
  await signIn();
  expect(replace).toHaveBeenCalledExactlyOnceWith(location.origin + "/billing?lang=en&" +
    (section === "invoices" ? "view=invoices" : "plan=pro"));
});

it.each([false, true])("keeps the draft and chosen app across sign-in with webConnected=%s", async webConnected => {
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  const {host, signIn, paths} = await startSignIn(() => Response.json({...session,email:address,webConnected}), false,
    {ok:true,sessionId:session.id}, false, session.id, "/#connect-googlesheets", "A draft for later");
  expect(host.querySelector("dialog")?.textContent).toContain("Google Sheets");
  expect(host.querySelector("dialog [data-provider-grid]")).toBeNull();
  await signIn();
  expect(paths).toEqual([start,approve,poll,probe]);
  expect(reload).toHaveBeenCalledOnce();
  expect(location.hash).toBe("#connect-googlesheets");
  if (webConnected) {
    expect(takeGuestDraft()).toBe("A draft for later");
    expect(takeGuestDraft()).toBeUndefined();
    return;
  }
  await act(async () => root.render(createElement(GuestChat, { account: session, key: "linked" })));
  expect(host.querySelector("textarea")!.value).toBe("A draft for later");
});

it("continues to the selected web app after adding the required AI and clears the link on cancel", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  const calls:string[] = [];
  vi.stubGlobal("fetch", async (url:string) => {
    calls.push(url);
    return Response.json({connected:true,id:session.id});
  });
  setLocale("en");
  history.replaceState(null, "", "/#connect-gmail");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, {account:{id:session.id,email:address}})));
  expect(host.querySelector("dialog")?.textContent).toContain("Connect Gmail");
  expect(host.querySelector("dialog input[type=email]")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('dialog button[data-provider="openai"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>("dialog button[data-api-choice]")!.click());
  host.querySelector<HTMLInputElement>("dialog input[name=apiKey]")!.value = "fixture";
  await act(async () => host.querySelector<HTMLFormElement>("dialog form")!.requestSubmit());
  expect(calls).toContain("/api/web/provider");
  expect(calls.some(path=>path.startsWith("/api/connectors"))).toBe(false);
  expect(reload).toHaveBeenCalledOnce();
  expect(location.hash).toBe("#connect-gmail");
  act(() => host.querySelector<HTMLButtonElement>('dialog button[aria-label]')!.click());
  expect(location.hash).toBe("");
});

it.each([session.id, "another-session"])("reconciles an unreadable successful poll with only its own grant (%s)", async id => {
  const {signIn, paths} = await startSignIn(() => Response.json({...session, id, email: address}),
    false, new Response('{"ok":'), false, session.id);
  await signIn();
  expect(paths).toEqual([start, approve, poll, probe]);
  if (id === session.id) expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id, session.environmentId);
  else expect(bindBrowserSession).not.toHaveBeenCalled();
});

it("rejects a conflicting receipt even if the current browser identity would match", async () => {
  const { signIn, paths } = await startSignIn(() => Response.json({...session, email: address}),
    false, {ok:true, sessionId:"other"}, false, session.id);
  await signIn();
  expect(paths).toEqual([start, approve, poll]);
  expect(bindBrowserSession).not.toHaveBeenCalled();
});

it("retries the session read after approval without using the device code twice", async () => {
  const read = vi.fn().mockReturnValueOnce(Response.json({}, {status:503}))
    .mockReturnValueOnce(Response.json({...session, email:address}));
  const { host, signIn, paths } = await startSignIn(read, true);
  await signIn();
  expect(paths).toEqual([start, approve, poll]);
  expect(bindBrowserSession).not.toHaveBeenCalled();
  await signIn();
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(bindBrowserSession).not.toHaveBeenCalled();
  await signIn();
  expect(paths).toEqual([start, approve, poll, poll, probe, probe]);
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id, session.environmentId);
  expect(host.querySelector("dialog")).toBeNull();
  expect(location.pathname).toBe("/");
  expect(host.querySelector("textarea")).toBeTruthy();
});

it.each([{email:"other@example.test"}, {personalBotControls:true}, {id:"other-session",email:address}])(
  "does not switch to a competing session %j after device approval", async other => {
    const {host, signIn} = await startSignIn(() => Response.json({...session, ...other}));
    await signIn();
    expect(bindBrowserSession).not.toHaveBeenCalled();
    expect(host.querySelector('input[type="email"]')).toBeTruthy();
    expect(host.textContent).not.toContain("other@example.test");
  },
);

it.each([undefined, address])("requires a verified matching email with an older worker, received %j", async email => {
  const {signIn} = await startSignIn(() => Response.json({...session, email}), false, {ok:true});
  await signIn();
  expect(bindBrowserSession).toHaveBeenCalledTimes(email ? 1 : 0);
});

it.each([undefined, ""])("allows the exact approved session with email %j without inventing its address", async email => {
  const {host, signIn} = await startSignIn(() => Response.json({...session, email}));
  await signIn();
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id, session.environmentId);
  expect(host.querySelector("dialog")).toBeNull();
  expect(host.textContent?.toLowerCase()).not.toContain(address);
});

it("ignores a session read completed after the sign-in dialog was dismissed", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const {host, signIn, paths} = await startSignIn(() => pending);
  await signIn();
  expect(paths).toEqual([start, approve, poll, probe]);
  act(() => host.querySelector<HTMLButtonElement>('dialog button[aria-label]')!.click());
  expect(host.querySelector("dialog")).toBeNull();
  await act(async () => finish(Response.json({...session, email:address})));
  expect(bindBrowserSession).not.toHaveBeenCalled();
  expect(localStorage.getItem("startupbot.web.session")).toBeNull();
});

it("returns to email entry when the approved cookie has expired", async () => {
  const {host, signIn} = await startSignIn(() => Response.json({}, {status:401}));
  await signIn();
  expect(host.querySelector('input[type="email"]')).toBeTruthy();
  expect(bindBrowserSession).not.toHaveBeenCalled();
});

it("rechecks a delayed approval exactly once after a lost web response",async () => {
  const {signIn, paths} = await startSignIn(() => Response.json({...session,email:address}), true,
    {ok:true, sessionId:session.id}, true);
  await signIn();
  await act(async () => {
    await vi.waitFor(() => expect(bindBrowserSession).toHaveBeenCalledTimes(1), {timeout:3000});
  });
  expect(paths).toEqual([start,approve,poll,poll,probe]);
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id, session.environmentId);
});

it("keeps the memory warning and its actions inside the active account dialog", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  history.replaceState(null, "", "/connect");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, { account:{id:"session-a",email:address} })));
  const dialog = host.querySelector("dialog")!;
  const signOut = Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === t("settings.account.signOutShort"))!;
  signOut.focus();
  act(() => signOut.click());
  const warning = dialog.querySelector("[data-settings-dialog]")!;
  expect(warning.querySelector("[role=alert]")?.textContent).toContain(t("settings.aiTwin.title"));
  expect(warning.querySelector("[data-sign-out-confirm]")).toBeTruthy();
  const cancel = warning.querySelector<HTMLButtonElement>("[data-autofocus]")!;
  expect(document.activeElement).toBe(cancel);
  act(() => cancel.click());
  expect(dialog.isConnected).toBe(true);
  expect(document.activeElement).toBe(signOut);
  expect(fetch.mock.calls.flat()).not.toContain("/api/auth/logout");
});

it("keeps both Ken icons on the account choice when the signed-in setup dialog closes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { animalArt } = await import("../../shared/bot-body");
  let mascot: "animal-dog" | "animal-cat" = "animal-dog";
  const discovery = vi.fn(async () => ({owner:"one",home:"",homeRevision:"",mascot,mascotRevision:mascot}));
  vi.stubGlobal("ogb", { personalAccount: {discovery} });
  vi.stubGlobal("fetch", async () => Response.json({}));
  history.replaceState(null, "", "/sign-in");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, { account:{id:"session-a",email:address} })));
  const selected = () => Array.from(host.querySelectorAll('[data-web-guest] img[width="42"], [data-web-guest] img[width="28"]'))
    .map(image => image.getAttribute("src"));
  expect(selected()).toEqual([animalArt("animal-dog").src, animalArt("animal-dog").src]);
  expect(host.querySelector("dialog")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-guest-model]")!.click());
  act(() => host.querySelector<HTMLButtonElement>('dialog button[aria-label]')!.click());
  expect(host.querySelector("dialog")).toBeNull();
  mascot = "animal-cat";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(selected()).toEqual([animalArt("animal-cat").src, animalArt("animal-cat").src]);
});

it("switches an open provider form to sign-in when a shop link arrives in the same tab", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => Response.json({}));
  setLocale("en");
  enterGuestMode();
  history.replaceState(null, "", "/sign-in");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat)));
  await act(async () => host.querySelector<HTMLButtonElement>('dialog button[data-provider="openai"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>("dialog button[data-api-choice]")!.click());
  expect(host.querySelector('dialog input[name=apiKey]')).not.toBeNull();
  expect(host.querySelector('input[type=email]')).toBeNull();
  await act(async () => {
    history.replaceState(null, "", "/#counter-pos");
    window.dispatchEvent(new Event("hashchange"));
  });
  expect(host.querySelector('dialog input[type=email]')).not.toBeNull();
  expect(host.querySelector('dialog [data-provider-grid]')).toBeNull();
  expect(host.querySelector('dialog input[name=apiKey]')).toBeNull();
  expect(location.hash).toBe("#counter-pos");
});

it("opens Ken after login and preserves the unsent message until the user requests AI", async () => {
  const { host, signIn } = await startSignIn(() => Response.json({ ...session, email: address, webConnected: false }));
  const type = (value: string) => typeDraft(host, value);
  type("Unsent text");
  await signIn();
  expect(host.querySelector("dialog")).toBeNull();
  expect(host.querySelector("textarea")!.value).toBe("Unsent text");
  type("Unsent text and more");
  expect(host.querySelector("dialog")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
  expect(host.querySelector("dialog [data-provider-grid]")).toBeTruthy();
  expect(host.querySelector("dialog input[type=email]")).toBeNull();
});

it("keeps the guest paperclips behind sign-in on both layouts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  vi.stubGlobal("fetch", async () => Response.json({}));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat)));
  const clips = host.querySelectorAll("button .lucide-paperclip");
  expect(clips).toHaveLength(2);
  for (const clip of clips) {
    await act(async () => clip.closest("button")!.click());
    expect(host.querySelector("dialog input[type=email]")).toBeTruthy();
    await act(async () => host.querySelector<HTMLButtonElement>("dialog button[aria-label]")!.click());
  }
});

it("keeps sign-in closed for verified accounts visiting the sign-in link", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  history.replaceState(null, "", "/sign-in");
  vi.stubGlobal("fetch", async () => Response.json({}));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, { account: { id: session.id, email: address } })));
  expect(host.querySelector("dialog")).toBeNull();
});

it("offers provider-specific models before entering an API key and resets on a provider switch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  setLocale("en");
  enterGuestMode();
  history.replaceState(null, "", "/sign-in");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat)));
  const open = async (provider: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button[data-provider="' + provider + '"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>("dialog button[data-api-choice]")?.click());
    return host.querySelector<HTMLSelectElement>("select[data-connect-model]")!;
  };
  const first = await open("openai");
  expect(first.value).toBe("");
  expect(Array.from(first.options, item => item.value)).toContain("gpt-5.4-mini");
  act(() => {
    first.value = "gpt-5.4-mini";
    first.dispatchEvent(new Event("change", {bubbles:true}));
  });
  expect(first.value).toBe("gpt-5.4-mini");
  const cancel = Array.from(host.querySelectorAll<HTMLButtonElement>("dialog form button")).find(b => b.textContent === "Cancel");
  await act(async () => cancel!.click());
  const second = await open("anthropic");
  const ids = Array.from(second.options, item => item.value);
  expect(second.value).toBe("");
  expect(ids).toContain("claude-sonnet-4-6");
  expect(ids).not.toContain("gpt-5.4-mini");
  expect(fetch.mock.calls.flat()).not.toContain("/api/web/provider");
});

it.each(["counter-zalo", "connect-gmail"])("protects an unsaved business profile before #%s navigation", async hash => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => Response.json({}));
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  history.replaceState(null, "", "/?lang=vi#settings");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, { account: {id:session.id,email:address} })));
  await act(async () => host.querySelector<HTMLButtonElement>("[data-profile-settings]")!.click());
  const editor = host.querySelector("[data-profile-editor]")!;
  expect(editor.closest('[data-settings-look="simple"]')).not.toBeNull();
  const requests: Array<() => void> = [];
  editor.addEventListener("startupbot:leave-profile", event => {
    event.preventDefault();
    requests.push((event as CustomEvent<() => void>).detail);
  });
  await navigateToHash(hash);
  expect(location.hash).toBe("#settings");
  expect(reload).not.toHaveBeenCalled();
  expect(host.querySelectorAll("dialog")).toHaveLength(1);
  expect(editor.isConnected).toBe(true);
  await navigateToHash(hash);
  expect(requests).toHaveLength(2);
  await act(async () => requests[0]());
  expect(location.hash).toBe("#settings");
  expect(editor.isConnected).toBe(true);
  await act(async () => requests[1]());
  expect(location.hash).toBe("#" + hash);
  expect(location.search).toBe("?lang=vi");
  expect(reload).toHaveBeenCalledTimes(hash === "counter-zalo" ? 1 : 0);
  if (hash === "connect-gmail") {
    expect(editor.isConnected).toBe(false);
    expect(host.querySelectorAll("dialog")).toHaveLength(1);
  }
});

it("restores the expanded usage row after verifying the same guest session on focus", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", new URL("https://app.startupbot.ai/"));
  const plan = {ready:true, via:"app", plan:"plus", email:address, remaining:80, ends:Date.now()+60000, models:["openrouter/auto"]};
  let waiting: Promise<Response> | undefined;
  vi.stubGlobal("fetch", async (url: string) =>
    url === "/api/web/startupbot-plan" ? waiting ?? Response.json(plan) : Response.json({}));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, {account:{id:session.id,email:address}})));
  await act(async () => host.querySelector<HTMLButtonElement>("[data-profile-settings]")!.click());
  const row = () => host.querySelector<HTMLButtonElement>('button[aria-controls="account-allowance"]');
  await act(async () => row()!.click());
  const allowance = () => host.querySelector("dialog progress");
  expect(allowance()?.getAttribute("value")).toBe("80");
  let finish!: (response: Response) => void;
  waiting = new Promise(resolve => {finish = resolve;});
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(allowance()).toBeNull();
  await act(async () => { finish(Response.json({...plan, remaining:60})); });
  expect(row()?.getAttribute("aria-expanded")).toBe("true");
  expect(allowance()?.getAttribute("value")).toBe("60");
});

it("asks the profile editor before dismissing Settings without a connected provider", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => Response.json({}));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, { account:{id:session.id,email:address} })));
  await act(async () => host.querySelector<HTMLButtonElement>("[data-profile-settings]")!.click());
  const dialog = host.querySelector("dialog")!;
  const editor = dialog.querySelector("form")!;
  const block = vi.fn((event: Event) => event.preventDefault());
  editor.addEventListener("startupbot:leave-profile", block);
  act(() => { dialog.dispatchEvent(new Event("cancel", {cancelable:true})); });
  const close = dialog.querySelector<HTMLButtonElement>("button[aria-label]")!;
  act(() => close.click());
  expect(block).toHaveBeenCalledTimes(2);
  expect(editor.isConnected).toBe(true);
  editor.removeEventListener("startupbot:leave-profile", block);
  act(() => close.click());
  expect(host.querySelector("dialog")).toBeNull();
});

it.each([
  { label:"signed in without a provider", account:{id:session.id,email:address,webConnected:false}, retry:true },
  { label:"signed out", account:undefined, retry:false },
  { label:"personal provider", account:{id:session.id,email:address,webConnected:true}, retry:false },
  { label:"temporary workspace", account:{id:session.id,webConnected:false}, retry:false },
])("handles a first plan outage for $label", async ({account,retry}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", new URL("https://app.startupbot.ai/"));
  setLocale("en");
  const lookup = vi.fn(async () => new Response(null, {status:503}));
  vi.stubGlobal("fetch", async (path:string) => path === "/api/web/startupbot-plan" ? lookup() : Response.json({}));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, {account})));
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(host.querySelector("dialog")).toBeNull();
  expect(Boolean(host.querySelector("main textarea"))).toBe(!retry);
  expect(host.textContent?.includes("Could not verify your plan")).toBe(retry);
});

it.each(["password","otp"])("asks before %s approval can replace a purchase session", async method => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  enterGuestMode();
  const reload = vi.fn();
  vi.stubGlobal("location", Object.assign(new URL("https://app.startupbot.ai/"), {reload}));
  localStorage.setItem("sb.plan.refresh.v1",String(Date.now()));
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm",confirm);
  const approvals:string[]=[];
  const paid = {ready:true,via:"purchase",plan:"pro",email:"buyer@example.test",remaining:80,ends:Date.now()+60000,models:["openrouter/auto"]};
  vi.stubGlobal("fetch",async (path:string,init?:RequestInit)=>{
    if(path==="/api/web/startupbot-plan")return Response.json({via:"purchase"});
    if(path==="https://startupbot.ai/billing/plan/status")return Response.json(paid);
    if(path===start)return Response.json({code:"ABCDE00000",sessionId:session.id});
    if(path===approve){
      const data=JSON.parse(String(init?.body));
      if(data.method==="send-code")return Response.json({sent:true});
      approvals.push(data.method);
      return Response.json({approved:true});
    }
    if(path===poll)return Response.json({ok:true,sessionId:session.id});
    if(path===probe)return Response.json({...session,email:address,webConnected:true});
    return Response.json({});
  });
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  await act(async()=>root.render(createElement(GuestChat)));
  expect(host.querySelector("[data-guest-model]")?.textContent).toContain("Smart Auto");
  typeDraft(host,"Private purchase draft");
  const click=async(label:string)=>{
    const button=Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent===label)!;
    await act(async()=>button.click());
  };
  const login=async()=>{
    await click(t("sidebar.connectApps"));
    const field=host.querySelector<HTMLInputElement>('dialog input[name="email"]')!;
    act(()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,address);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const submit=()=>act(async()=>host.querySelector<HTMLFormElement>("dialog form")!.requestSubmit());
    expect(host.querySelector('dialog input[name="password"]')).not.toBeNull();
    if(method==="otp") await act(async()=>host.querySelector<HTMLButtonElement>("dialog button[data-email-code]")!.click());
    host.querySelector<HTMLInputElement>("dialog input[name="+method+"]")!.value=method==="otp"?"12345678":"fixture";
    await submit();
  };
  await login();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(t("paidChat.confirmExit"));
  expect(approvals).toEqual([]);
  expect(host.querySelector("dialog")).toBeNull();
  expect(host.querySelector("textarea")?.value).toBe("Private purchase draft");
  expect(bindBrowserSession).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  await login();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(approvals).toEqual([method==="otp"?"confirm":"password"]);
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id,session.environmentId);
  expect(reload).toHaveBeenCalledOnce();
  expect(takeGuestDraft(session.id)).toBeUndefined();
});

it.each([
  {purchase:false,dismissed:false},{purchase:false,dismissed:true,rotated:true},
  {purchase:false,dismissed:false,connected:true},{purchase:false,dismissed:true,connected:true},
  {purchase:false,dismissed:true,connected:true,rejected:true},
  {purchase:true,dismissed:false},{purchase:true,dismissed:true},
])("guards paid drafts across provider changes, purchased=$purchase dismissed=$dismissed connected=$connected rejected=$rejected", async ({
  purchase, dismissed, connected=false, rejected=false, rotated=connected && !rejected,
}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  enterGuestMode();
  const replace = vi.fn();
  vi.stubGlobal("location", Object.assign(new URL("https://app.startupbot.ai/"), {replace}));
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const nextSession = rotated ? "rotated-provider-session" : session.id;
  if (!purchase) {
    localStorage.setItem("startupbot.web.session", session.id);
    bindBrowserSession(session.id, session.environmentId);
  }
  const providerSessions: (string | null)[] = [];
  const provider = vi.fn(async (_body:string) => {
    await pending;
    if (rejected) return Response.json({error:"Already connected"}, {status:409});
    return Response.json({connected:true,id:nextSession});
  });
  if(purchase)localStorage.setItem("sb.plan.refresh.v1",String(Date.now()));
  const paid = {ready:true, via:purchase?"purchase":"app", plan:"plus", email:address, remaining:80, ends:Date.now()+60000, models:["openrouter/auto"]};
  vi.stubGlobal("fetch", async (path:string, init?:RequestInit) => {
    if (path === "/api/web/provider") providerSessions.push(new Headers(init?.headers).get("x-startupbot-session"));
    if (purchase && path === "/api/web/startupbot-plan") return Response.json({via:"purchase"});
    if (purchase && path === "https://startupbot.ai/billing/plan/status") return Response.json(paid);
    if (path === (purchase?"/api/web/temporary":"/api/web/provider") && init?.method === "POST") return provider(String(init.body));
    if (path === "/api/web/startupbot-plan") return Response.json(init?.method === "POST" ? {prepared:true} : paid);
    return Response.json({});
  });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat, {account:purchase?undefined:{...session, email:address, webConnected:connected}})));
  expect(host.querySelector("[data-guest-model]")?.textContent).toContain("Smart Auto");
  typeDraft(host,"Private paid draft");
  const apps = Array.from(host.querySelectorAll<HTMLButtonElement>("aside button")).find(b => b.textContent === t("sidebar.connectApps"))!;
  await act(async () => apps.click());
  await act(async () => host.querySelector<HTMLButtonElement>('dialog button[data-provider="openai"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>("dialog button[data-api-choice]")!.click());
  host.querySelector<HTMLInputElement>("dialog input[name=apiKey]")!.value = "fixture";
  const submit = () => act(async () => host.querySelector<HTMLFormElement>("dialog form")!.requestSubmit());
  await submit();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(t("paidChat.confirmExit"));
  expect(provider).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(host.querySelector("textarea")!.value).toBe("Private paid draft");
  await submit();
  expect(provider).toHaveBeenCalledOnce();
  expect(JSON.parse(provider.mock.calls[0]![0]).manage).toBe(purchase ? undefined : "add");
  expect(provider.mock.calls[0]![0]).not.toContain("Private paid draft");
  if (dismissed) {
    const close = host.querySelector<HTMLButtonElement>("dialog > button")!;
    await act(async () => close.click());
    if (!purchase) {
      expect(close.disabled).toBe(true);
      const form = host.querySelector("dialog form")!;
      await act(async () => {
        host.querySelector("dialog")!.dispatchEvent(new Event("cancel", {cancelable:true}));
        location.hash = "#connect-gmail";
        window.dispatchEvent(new Event("hashchange"));
      });
      expect(host.querySelector("dialog form")).toBe(form);
      expect(host.querySelector("textarea")!.value).toBe("Private paid draft");
    } else typeDraft(host,"Continued after closing");
  }
  await act(async () => release());
  if (rejected) {
    const close = host.querySelector<HTMLButtonElement>("dialog > button")!;
    expect(close.disabled).toBe(false);
    await act(async () => close.click());
    expect(host.querySelector("dialog")).toBeNull();
    expect(host.querySelector("textarea")!.value).toBe("Private paid draft");
    expect(replace).not.toHaveBeenCalled();
  } else if (dismissed && purchase) {
    expect(replace).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")!.value).toBe("Continued after closing");
  } else expect(replace).toHaveBeenCalledExactlyOnceWith("/");
  if (!purchase) {
    await serverFetch("/api/web/provider");
    expect(providerSessions).toEqual([session.id, nextSession]);
    expect(browserStorageOwner()).toBe(session.environmentId);
    expect(localStorage.getItem("startupbot.web.session")).toBe(nextSession);
  }
  expect(sessionStorage.getItem("startupbot.web.pending-message")).toBeNull();
});

it("takes the signed-in draft once and protects a new paid draft when opening a shop", async () => {
  const { host, signIn } = await startSignIn(() => Response.json({ ...session, email: address, webConnected: false }));
  const compose = (text: string) => {
    const field = host.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  compose("First guest draft");
  // happy-dom emits an extra hashchange for replaceState, unlike browser history.
  const reload = vi.fn();
  const page = Object.assign(new URL(location.pathname, "https://app.startupbot.ai"), { reload });
  vi.stubGlobal("location", page);
  vi.spyOn(history, "replaceState").mockImplementation((_state, _unused, url) => {
    if (url != null) page.href = new URL(url, page).href;
  });
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  const relay = await import("@/lib/relay-server");
  const request = relay.serverFetch;
  const paid = {ready:true, via:"app", plan:"plus", email:address, remaining:80, ends:Date.now()+60000, models:["openrouter/auto"]};
  const sends: string[] = [];
  let active = true;
  vi.spyOn(relay, "serverFetch").mockImplementation(async (path, options) => {
    if (path !== "/api/web/startupbot-plan") return request(path, options);
    if (options?.method !== "POST") return Response.json(active ? paid : {ready:false});
    const data = JSON.parse(String(options.body));
    if (data.prepare) return Response.json({prepared:true});
    sends.push(data.text);
    return Response.json({reply:"Done"});
  });
  await signIn();
  expect(host.querySelector("dialog")).toBeNull();
  expect(host.querySelector("[data-guest-model]")?.textContent).toContain("Smart Auto");
  expect(host.querySelector("textarea")!.value).toBe("First guest draft");
  compose("Edited paid message");
  await act(async () => host.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
  expect(sends).toEqual(["Edited paid message"]);
  expect(host.querySelector("textarea")!.value).toBe("");
  compose("New private draft");
  const openShop = () => act(async () => {
    history.replaceState(null, "", "/?chat=startupbot#counter-pos");
    window.dispatchEvent(new Event("hashchange"));
  });
  await openShop();
  expect(confirm).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  expect(location.hash).toBe("");
  expect(location.search).toBe("?chat=startupbot");
  expect(host.querySelector("textarea")!.value).toBe("New private draft");
  await openShop();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem("startupbot.web.pending-message")).toBeNull();
  active = false;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(host.querySelector("[data-startupbot-plan]")).toBeNull();
  expect(host.querySelector("textarea")!.value).toBe("");
  expect(sends).toEqual(["Edited paid message"]);
});

it("propagates an already committed settings session rotation after dismissal",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  setLocale("en");
  enterGuestMode();
  const pending=Promise.withResolvers<Response>();
  const post=vi.fn(()=>pending.promise);
  vi.stubGlobal("fetch",post);
  const host=document.body.appendChild(document.createElement("div"));root=createRoot(host);
  const beforeOpen=vi.fn();
  const choice=providers.find(p=>p.id==="openai")!;
  await act(async()=>root.render(createElement(ConnectModel,{choice,manage:"replace",beforeOpen,cancel:vi.fn()})));
  host.querySelector<HTMLInputElement>("input[name=apiKey]")!.value="fixture";
  await act(async()=>host.querySelector<HTMLFormElement>("form")!.requestSubmit());
  expect(post).toHaveBeenCalledOnce();
  await act(async()=>root.render(null));
  await act(async()=>pending.resolve(Response.json({connected:true,id:"rotated"})));
  expect(beforeOpen).toHaveBeenCalledExactlyOnceWith("rotated");
});
