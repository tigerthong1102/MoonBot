// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale, t } from "@/lib/i18n";
import { bindBrowserSession, enterGuestMode } from "@/lib/relay-server";
import { GuestChat } from "./GuestChat";

vi.mock("@/lib/account-human-check", () => ({ checkHuman: async () => "test-proof" }));
vi.mock("@/lib/relay-server", async load => ({ ...await load<object>(), bindBrowserSession: vi.fn() }));
vi.mock("./BrowserProfileMenu", () => ({ default: () => null }));
vi.mock("./BrowserDownloads", () => ({ BrowserDownloads: () => null }));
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
  vi.clearAllMocks();
  document.body.replaceChildren();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

async function startSignIn(read: () => Response | Promise<Response>, firstPending = false, receipt: object = {ok:true, sessionId: session.id}, lost = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/web/featured-model") return Response.json({});
    paths.push(path);
    if (path === start) return Response.json({code: "ABCDE00000"});
    if (path === approve) {
      if (lost) throw Error("lost response");
      return Response.json({ approved:true });
    }
    if (path === poll) {
      if (firstPending) {
        firstPending = false;
        return Response.json({pending:true}, {status:202});
      }
      return Response.json(receipt);
    }
    if (path === probe) return read();
    throw Error("Unexpected request");
  });
  setLocale("en");
  enterGuestMode();
  history.replaceState(null, "", "/sign-in");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(GuestChat)));
  const input = host.querySelector<HTMLInputElement>('input[type="email"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, address.toUpperCase());
    input.dispatchEvent(new Event("input", { bubbles:true }));
  });
  await act(async () => host.querySelector("form")!.requestSubmit());
  expect(paths).toEqual([]);
  expect(host.textContent).not.toContain(t("native.accountChat.deviceMatch"));
  const password = Array.from(host.querySelectorAll("button")).find(b => b.textContent === t("native.accountChat.passwordLabel"))!;
  await act(async () => password.click());
  host.querySelector<HTMLInputElement>('input[name="password"]')!.value = "test only";
  const signIn = () => act(async () => { host.querySelector("form")!.requestSubmit(); });
  return { host, signIn, paths };
}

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
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(host.querySelector("dialog")?.textContent).toContain(address);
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
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(host.querySelector("dialog")?.textContent?.toLowerCase()).not.toContain(address);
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
  expect(bindBrowserSession).toHaveBeenCalledExactlyOnceWith(session.id);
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
  act(() => host.querySelector<HTMLButtonElement>('dialog button[aria-label]')!.click());
  expect(host.querySelector("dialog")).toBeNull();
  mascot = "animal-cat";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(selected()).toEqual([animalArt("animal-cat").src, animalArt("animal-cat").src]);
});
