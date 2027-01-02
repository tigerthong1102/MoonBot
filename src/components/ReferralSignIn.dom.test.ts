// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import entry from "../../shared/friend-invites/referral-entry.json";
import login from "../../shared/friend-invites/referral-login.json";
import factors from "../../shared/friend-invites/referral-factor.json";
import { referralSignIn } from "./ReferralSignIn";

vi.mock("@/lib/i18n", () => ({ activeLocale: () => "fa", loadLocale: async () => {} }));
vi.mock("@/lib/brand", () => ({ productName: () => "StartupBot" }));

const route = "/referrals?lang=fa";
const request = vi.fn<typeof fetch>();
const status = (state: string) => new Response(null, { headers: { "x-startupbot-referrals": state } });
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", request);
  vi.spyOn(location, "replace").mockImplementation(() => {});
  history.replaceState(null, "", route);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  request.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.title = "";
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

async function openPage() {
  await act(async () => root.render(await referralSignIn()));
  expect(request).toHaveBeenCalledExactlyOnceWith(route, expect.objectContaining({
    method: "HEAD", credentials: "same-origin", cache: "no-store", redirect: "error",
  }));
}

it.each(["503", "offline", "signed-out"])("keeps sign-in on the app when the session check returns %s", async state => {
  if (state === "offline") request.mockRejectedValueOnce(new TypeError("offline"));
  else request.mockResolvedValueOnce(state === "503" ? new Response(null, { status: 503 }) : status(state));
  await openPage();
  expect(location.replace).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("startupbot.referrals.verifier")).toBeNull();
  expect(document.querySelector('main[dir="rtl"] form input[name="email"]')).toBeTruthy();
});

it("keeps the app language on a direct visit without a language parameter", async () => {
  history.replaceState(null, "", "/referrals");
  request.mockResolvedValueOnce(status("signed-out"));
  await openPage();
  expect(document.querySelector("main")?.dir).toBe("rtl");
});

it("preserves a request for English even when the app language is Persian", async () => {
  history.replaceState(null, "", "/referrals?lang=en");
  request.mockResolvedValueOnce(status("guest"));
  await act(async () => root.render(await referralSignIn()));
  expect(location.replace).toHaveBeenCalledWith(expect.stringContaining("/account/referrals?lang=en#"));
  expect(location.search).toBe("?lang=en");
});

it("continues to Accounts for a confirmed guest and keeps the requested language", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 200 }));
  await openPage();
  expect(location.replace).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(
    /^https:\/\/startupbot-accounts\.startupbot-pilot-038904\.workers\.dev\/account\/referrals\?lang=fa#[a-f0-9]{64}$/,
  ));
  expect(document.querySelector("form")).toBeNull();
});

it.each(["guest", "authenticated"])("checks the account change on a %s return from the issuer", async current => {
  history.replaceState(null, "", route + "#continue=" + "a".repeat(48));
  sessionStorage.setItem("startupbot.referrals.verifier", "b".repeat(64));
  request.mockResolvedValueOnce(status(current)).mockResolvedValueOnce(new Response(null, { status: 409 }));
  await act(async () => root.render(await referralSignIn()));
  expect(request).toHaveBeenCalledTimes(2);
  expect(new Headers(request.mock.calls[1][1]?.headers).get("x-startupbot-connect")).toBe("exchange");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(entry.fa[3]);
  expect(location.replace).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("startupbot.referrals.verifier")).toBeNull();
  expect(location.hash).toBe("");
});

it.each(["authenticated", "guest", "signed-out", "unknown"])("checks the current %s session after a hidden exchange route", async next => {
  history.replaceState(null, "", route + "#continue=" + "a".repeat(48));
  sessionStorage.setItem("startupbot.referrals.verifier", "b".repeat(64));
  request.mockResolvedValueOnce(status("guest")).mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(status(next));
  await act(async () => root.render(await referralSignIn()));
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2][1]?.method).toBe("HEAD");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(next === "authenticated" ? entry.fa[3] : undefined);
  expect(location.replace).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("startupbot.referrals.verifier")).toBeNull();
  expect(location.hash).toBe("");
});

it("opens the dashboard directly for an existing app session", async () => {
  request.mockResolvedValueOnce(status("authenticated"));
  await openPage();
  expect(location.replace).toHaveBeenCalledExactlyOnceWith(route);
  expect(document.querySelector("form")).toBeNull();
});

async function emailForm() {
  request.mockResolvedValueOnce(status("signed-out"));
  await openPage();
  const form = document.querySelector("form")!;
  act(() => form.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!.click());
  const field = form.querySelector<HTMLInputElement>("input[name=email]")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "person@example.test");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return form;
}

it.each([
  [503, "سرویس ورود در دسترس نیست"],
  [0, "اتصال برقرار نشد"],
  [401, "credentials"],
  [429, "limited"],
  [409, entry.fa[3]],
] as const)("distinguishes connection errors from sign-in failures (%i)", async (http, message) => {
  const form = await emailForm();
  if (http) request.mockResolvedValueOnce(new Response(null, { status: http }));
  else request.mockRejectedValueOnce(new TypeError("offline"));
  await act(async () => form.requestSubmit());
  const alert = form.querySelector('[role="alert"]')!.textContent;
  expect(alert).toContain(http === 401 ? login.fa[4] : http === 429 ? factors.fa[3] : message);
  expect(form.querySelector<HTMLButtonElement>("[data-primary]")!.disabled).toBe(false);
  expect(location.replace).not.toHaveBeenCalled();
});

it.each([false, true])("retains dashboard intent on the account fallback and stays put on identity conflict (overview=%s)", async overview => {
  const suffix = overview ? "&view=overview" : "";
  history.replaceState(null, "", route + suffix);
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  const form = await emailForm();
  expect(document.querySelector<HTMLAnchorElement>("a")?.hash).toBe("#referrals=fa" + suffix);
  request.mockResolvedValueOnce(new Response(null, { status: 409 }));
  await act(async () => form.requestSubmit());
  expect(form.querySelector('[role="alert"]')?.textContent).toContain(entry.fa[3]);
  expect(location.search).toBe("?lang=fa" + suffix);
  expect(location.replace).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it("releases a stalled request and ignores its late response during a retry", async () => {
  const form = await emailForm();
  vi.useFakeTimers();
  const first = Promise.withResolvers<Response>();
  const next = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  const button = form.querySelector<HTMLButtonElement>("[data-primary]")!;
  act(() => form.requestSubmit());
  const signal = request.mock.calls.at(-1)![1]!.signal!;
  expect(button.disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(signal.aborted).toBe(true);
  expect(button.disabled).toBe(false);
  expect(form.querySelector('[role="alert"]')?.textContent).toContain("اتصال برقرار نشد");
  act(() => form.requestSubmit());
  await act(async () => first.resolve(Response.json({ ok: true })));
  expect(button.disabled).toBe(true);
  expect(location.replace).not.toHaveBeenCalled();
  await act(async () => next.resolve(Response.json({ challengeId: "a".repeat(40) })));
  expect(form.querySelector("[name=otp]")).not.toBeNull();
  expect(button.disabled).toBe(false);
});

it("unlocks the form when an email code expires during verification", async () => {
  const form = await emailForm();
  vi.useFakeTimers();
  const late = Promise.withResolvers<Response>();
  request.mockResolvedValueOnce(Response.json({ challengeId: "b".repeat(40) })).mockReturnValueOnce(late.promise);
  await act(async () => form.requestSubmit());
  await act(async () => { await vi.advanceTimersByTimeAsync(119000); });
  form.querySelector<HTMLInputElement>("[name=otp]")!.value = "00001234";
  act(() => form.requestSubmit());
  const signal = request.mock.calls.at(-1)![1]!.signal!;
  expect(signal.aborted).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(signal.aborted).toBe(true);
  expect(form.querySelector('[role="alert"]')?.textContent).toBe(login.fa[5]);
  expect(form.querySelector("[name=otp]")).toBeNull();
  expect(form.querySelector("button:disabled")).toBeNull();
  await act(async () => late.resolve(Response.json({ ok: true })));
  expect(location.replace).not.toHaveBeenCalled();
});

it("submits eight ASCII email digits and six authenticator digits after a localized paste", async () => {
  request.mockResolvedValueOnce(status("signed-out"));
  await openPage();
  const form = document.querySelector("form")!;
  const email = "person@example.test";
  const first = "a".repeat(40), second = "b".repeat(40);
  request.mockResolvedValueOnce(Response.json({ challengeId: first, factor: false }))
    .mockResolvedValueOnce(Response.json({ challengeId: second, factor: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  act(() => form.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!.click());
  async function submit(name: string, pasted: string, expected: string) {
    const field = form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    const value = field.hasAttribute("maxlength") ? pasted.slice(0, field.maxLength) : pasted;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(field.value).toBe(expected);
    await act(async () => form.requestSubmit());
  }
  await submit("email", email, email);
  await submit("otp", "۰۱۲۳ ۴۵۶۷", "01234567");
  await submit("code", "098 765", "098765");
  const submissions = request.mock.calls.slice(1).map(([url, init]) => {
    expect(url).toBe("/referrals");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("x-startupbot-connect")).toBe("sign-in");
    return JSON.parse(String(init?.body));
  });
  expect(submissions).toEqual([
    { action: "send", email, lang: "fa" },
    { action: "email", email, challengeId: first, otp: "01234567" },
    { action: "factor", email, challengeId: second, code: "098765" },
  ]);
  expect(location.replace).toHaveBeenCalledExactlyOnceWith(route);
});
