// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, vi, it, expect } from "vitest";
import { bindBrowserSession } from "@/lib/relay-server";
import { FriendInviteDialog } from "./FriendInviteDialog";
import { loadLocale, setLocale } from "@/lib/i18n";
import { friendAddress, friendDownloadUrl, friendLink, inviteEdition } from "../../shared/friend-invite";

const sender = "owner@example.test";
const send = vi.fn(), close = vi.fn(), openExternal = vi.fn();
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ogb", { personalAccount: { inviteFriend: send, friendCode: async () => "K7N3Q8TX52" }, openExternal });
  setLocale("en");
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  setLocale("en");
});

async function show(email: string | null = sender) {
  await act(async () => root.render(createElement(FriendInviteDialog, { sender: email, close })));
  const input = document.querySelector("input")!;
  const submit = document.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { input, submit, type };
}

it("focuses the field, disables empty, invalid and self addresses and sends once", async () => {
  await loadLocale("vi");
  const { input, submit, type } = await show();
  expect(document.activeElement).toBe(input);
  expect(document.body.textContent).not.toContain(sender);
  expect(document.getElementById("invite-friend-note")).toBeNull();
  expect(input.hasAttribute("aria-describedby")).toBe(false);
  expect(document.querySelector('label[for="' + input.id + '"]')?.textContent).toBe(inviteEdition("vi").strings.email);
  expect(submit.disabled).toBe(true);
  for (const address of ["not an address", "a@example.test,b@example.test", sender.toUpperCase()]) {
    type(address);
    expect(submit.disabled).toBe(true);
  }
  type("Friend+1@example.test");
  expect(submit.disabled).toBe(false);
  let complete!: (status: number) => void;
  send.mockReturnValueOnce(new Promise<number>(resolve => { complete = resolve; }));
  act(() => { submit.click(); submit.click(); });
  expect(send).toHaveBeenCalledExactlyOnceWith(sender, "friend+1@example.test", "vi");
  expect(submit.disabled).toBe(true);
  await act(async () => complete(202));
  expect(document.querySelector('[role="status"]')!.textContent).toContain("Friend+1@example.test");
  expect(document.activeElement?.textContent).toBe("Xong");
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(close).toHaveBeenCalledOnce();
});

it("keeps Tab inside the invite when the browser skips buttons", async () => {
  const { input, submit, type } = await show();
  const tab = (shiftKey = false) => {
    const key = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, shiftKey });
    act(() => { document.activeElement!.dispatchEvent(key); });
    expect(key.defaultPrevented).toBe(true);
    return document.activeElement;
  };
  const copy = button(inviteEdition("en").strings.copy);
  const picker = document.querySelector("select");
  expect(copy.title).toBe(inviteEdition("en").strings.copy);
  expect(copy.querySelector(".sr-only")?.textContent).toBe(copy.title);
  expect(tab()).toBe(copy);
  expect(tab(true)).toBe(input);
  type("friend@example.test");
  expect(tab()).toBe(submit);
  expect(tab()).toBe(copy);
  expect(tab()).toBe(picker);
  expect(tab(true)).toBe(copy);
  expect(send).not.toHaveBeenCalled();
});

it.each([401, 429, 503])("keeps the address after %i and never falls back to a second send", async status => {
  send.mockResolvedValueOnce(status);
  const { input, submit, type } = await show();
  type("person@example.test");
  act(() => submit.focus());
  await act(async () => submit.click());
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("person@example.test");
  expect(input.getAttribute("aria-describedby")).toBe("invite-friend-note");
  expect(document.querySelector('[role="status"]')!.textContent).toBeTruthy();
  expect(openExternal).not.toHaveBeenCalled();
  expect(submit.disabled).toBe(true);
  type("other@example.test");
  expect(submit.disabled).toBe(false);
});

it("requires an account instead of sending a draft without attribution", async () => {
  await loadLocale("vi");
  await show(null);
  expect(document.body.textContent).toContain(inviteEdition("vi").strings.signedOut);
  expect(document.querySelector("input")).toBeNull();
  expect(document.body.textContent).not.toContain(inviteEdition("vi").strings.copy);
  expect(document.body.textContent).not.toContain(inviteEdition("vi").strings.dashboard);
  expect(document.querySelector("code")).toBeNull();
});

it("only uses public download destinations and refuses mail header injection", () => {
  expect(friendDownloadUrl("zh")).toBe("https://startupbot.ai/zh-cn/download/");
  expect(friendDownloadUrl("../other")).toBe("https://startupbot.ai/en/download/");
  for (const bad of ["a@-x.test", "a@t..test", "a@x.test\n", "a.b@t.test?bcc=a@t.test", "a%0a@x.test", "x".repeat(65) + "@x.test"])
    expect(friendAddress(bad)).toBeNull();
});

function selectLanguage(id: string) {
  const picker = document.querySelector("select")!;
  expect(picker.options).toHaveLength(69);
  act(() => {
    picker.value = id;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label)!;

it("uses the current app language and keeps an optional globe choice while typing", async () => {
  await loadLocale("vi");
  const { type, submit, input } = await show();
  const picker = document.querySelector<HTMLSelectElement>("select[name=recipientLanguage]")!;
  expect(picker.closest("header")).toBeTruthy();
  expect(input.nextElementSibling).toBe(submit);
  expect(document.querySelectorAll('button[type="submit"]')).toHaveLength(1);
  expect(picker.value).toBe("vi");
  expect(picker.getAttribute("aria-label")).toBe("Ngôn ngữ của người nhận");
  expect(picker.closest("label")?.querySelector("svg")).toBeTruthy();
  expect(document.body.textContent).not.toContain("Ngôn ngữ của người nhận");
  expect(document.body.textContent).not.toContain(inviteEdition("vi").strings.dashboard);
  for (const id of ["ko", "ps", "vi", "ko"]) {
    selectLanguage(id);
    const buttons = [...document.querySelectorAll("button")];
    expect(buttons.filter(b => b.textContent === "Sao chép liên kết")).toHaveLength(1);
    expect(document.querySelector("code")?.textContent).toBe(friendLink("K7N3Q8TX52"));
  }
  type("partial@");
  type("friend@example.test");
  expect(picker.value).toBe("ko");
  expect(submit.textContent).toBe("Gửi");
  send.mockResolvedValueOnce(202);
  await act(async () => submit.click());
  expect(send).toHaveBeenCalledExactlyOnceWith(sender, "friend@example.test", "ko");
});

it("keeps the action in interface reading order and the email itself left-to-right", async () => {
  await loadLocale("fa");
  const { input, submit } = await show();
  selectLanguage("en");
  expect(input.dir).toBe("ltr");
  expect(submit.parentElement?.dir).toBe("rtl");
  expect(input.nextElementSibling).toBe(submit);
});

it("sends in the selected language without showing the email body in the dialog", async () => {
  send.mockResolvedValueOnce(202);
  const { submit, type } = await show();
  type("friend@example.test");
  selectLanguage("ps");
  expect(document.querySelector('option[value="ps"]')?.getAttribute("dir")).toBe("rtl");
  expect(document.body.textContent).not.toContain(inviteEdition("ps").strings.body);
  expect(document.body.textContent).not.toContain(inviteEdition("en").strings.body);
  expect(submit.textContent).toBe("Send");
  await act(async () => submit.click());
  expect(send).toHaveBeenCalledExactlyOnceWith(sender, "friend@example.test", "ps");
});

it("uses the same browser session on app.startupbot.ai for the referral link and email", async () => {
  const code = "K7N3Q8TX52";
  const api = vi.fn()
    .mockResolvedValueOnce(Response.json({ sender, code }))
    .mockResolvedValueOnce(Response.json({ accepted: true }, { status: 202 }));
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  vi.stubGlobal("ogb", undefined);
  vi.stubGlobal("fetch", api);
  bindBrowserSession("friends-test");
  try {
    await loadLocale("vi");
    const { type, submit } = await show();
    await act(async () => {});
    await act(async () => button(inviteEdition("vi").strings.copy).click());
    expect(new Headers(api.mock.calls[0][1].headers).get("x-startupbot-invite-locale")).toBe("vi");
    expect(copy).toHaveBeenCalledWith("https://app.startupbot.ai/" + code);
    selectLanguage("ko");
    type("recipient@example.test");
    await act(async () => submit.click());
    expect(api).toHaveBeenCalledTimes(2);
    for (const [url, init] of api.mock.calls) {
      expect(url).toBe("/api/web/friend-invites");
      expect(init.headers.get("x-startupbot-session")).toBe("friends-test");
      expect(init.redirect).toBe("error");
    }
    expect(api.mock.calls[1][1].method).toBe("POST");
    expect(api.mock.calls[1][1].headers.get("x-startupbot-invite-locale")).toBe("vi");
    expect(JSON.parse(api.mock.calls[1][1].body)).toEqual({ sender, email: "recipient@example.test", lang: "ko" });
    expect(document.querySelector('[role="status"]')!.textContent).toContain("recipient@example.test");
    expect(send).not.toHaveBeenCalled();
  } finally { bindBrowserSession(""); }
});

it("shows the published heading without altering the personal referral link", async () => {
  const friendCode = vi.fn().mockResolvedValue({ code: "K7N3Q8TX52", title: "Build together" });
  vi.stubGlobal("ogb", { personalAccount: { inviteFriend: send, friendCode }, openExternal });
  await show();
  expect(document.querySelector("#invite-friend-title")?.textContent).toBe("Build together");
  expect(document.body.textContent).toContain("https://app.startupbot.ai/K7N3Q8TX52");
  selectLanguage("vi");
  expect(friendCode).toHaveBeenCalledTimes(1);
  expect(document.querySelector("#invite-friend-title")?.textContent).toBe("Build together");
});

it("keeps a single personal link when the email language changes", async () => {
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const friendCode = vi.fn().mockResolvedValue("K7N3Q8TX52");
  vi.stubGlobal("ogb", { personalAccount: { inviteFriend: send, friendCode }, openExternal });
  await show();
  selectLanguage("vi");
  const url = "https://app.startupbot.ai/K7N3Q8TX52";
  const link = document.querySelector("code")!;
  expect(link.dir).toBe("ltr");
  expect(link.textContent).toBe(url);
  expect(link.querySelector("strong")?.textContent).toBe("K7N3Q8TX52");
  await act(async () => button("Copy link").click());
  expect(friendCode).toHaveBeenCalledWith(sender, "en");
  expect(copy).toHaveBeenCalledExactlyOnceWith(url);
});

it("shares only the displayed link and leaves the choice of destination to the user", async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "share", { value: share, configurable: true });
  try {
    const { type } = await show();
    type("private@example.test");
    for (const lang of ["vi", "ja", "es", "fa"]) {
      selectLanguage(lang);
      const url = friendLink("K7N3Q8TX52");
      expect(document.querySelector("code")?.textContent).toBe(url);
      expect(document.body.textContent).not.toMatch(/Zalo|Messenger|WhatsApp|Telegram/);
      await act(async () => button("Share").click());
      expect(share).toHaveBeenLastCalledWith({ url });
    }
    expect(openExternal).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, "share");
  }
});

it("uses the system share sheet without sending on cancellation", async () => {
  const share = vi.fn().mockRejectedValue(new DOMException("Canceled", "AbortError"));
  Object.defineProperty(navigator, "share", { value: share, configurable: true });
  try {
    (await show()).type("friend@example.test");
    selectLanguage("ko");
    await act(async () => button("Share").click());
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: friendLink("K7N3Q8TX52") });
    expect(openExternal).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, "share");
  }
});

it("keeps signed-in shares unavailable until a failed code lookup succeeds on retry", async () => {
  const friendCode = vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValue("ab".repeat(12));
  vi.stubGlobal("ogb", { personalAccount: { inviteFriend: send, friendCode }, openExternal });
  await show();
  const { strings } = inviteEdition("en");
  expect(document.body.textContent).toContain(strings.lookupFailed);
  expect(document.body.textContent).not.toContain(strings.failed);
  expect(document.body.textContent).not.toContain(strings.copy);
  expect(document.querySelector("code")).toBeNull();
  act(() => button("Retry").focus());
  await act(async () => button("Retry").click());
  expect(document.activeElement).toBe(document.querySelector('input[type="email"]'));
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(close).toHaveBeenCalledOnce();
  expect(friendCode).toHaveBeenCalledTimes(2);
  expect(button(inviteEdition("en").strings.copy)).toBeTruthy();
});
