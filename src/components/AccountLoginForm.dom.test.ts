// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { activeLocale, setLocale } from "@/lib/i18n";
import { AccountLoginForm } from "./AccountLoginForm";
import { BrowserEmail } from "./BrowserEmail";
import { EmailCodeForm } from "./EmailCodeForm";

it.each([
  ["zh", "zh-cn", "继续即表示"],
  ["zh-tw", "zh-tw", "繼續即表示"],
  ["zh-hk", "zh-tw", "繼續即表示"],
  ["pt", "pt-br", "Ao continuar"],
])("uses the selected language's terms and mobile form styles for %s", (locale, edition, disclosure) => {
  const previous = activeLocale();
  try {
    setLocale(locale);
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(createElement(BrowserEmail, { onSignedIn: vi.fn() }));
    expect(host.querySelector('[data-account-entry] form input[type="email"]')).not.toBeNull();
    const terms = host.querySelector("a")!;
    expect(terms.href).toBe("https://startupbot.ai/" + edition + "/terms/");
    expect(terms.textContent).toContain(disclosure);
  } finally {
    setLocale(previous);
  }
});

async function enterAddress(host: HTMLElement) {
  const email = host.querySelector<HTMLInputElement>('input[type="email"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(email, "qa@example.test");
    email.dispatchEvent(new Event("input", { bubbles:true }));
  });
  await act(async () => host.querySelector("form")!.requestSubmit());
}

it.each([
  ["۰۱۲۳۴۵", "012345"],
  ["１２３４５６", "123456"],
  ["abc-123456", "abc-123456"],
  ["12345678", "12345678"],
])("normalizes six decimal authenticator digits and preserves recovery codes (%s)", async (input, expected) => {
  const direct = vi.fn().mockResolvedValueOnce("password").mockResolvedValueOnce("factor").mockResolvedValueOnce("ok");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const complete = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(createElement(AccountLoginForm, { direct, complete })));
    await enterAddress(host);
    await act(async () => host.querySelector<HTMLButtonElement>("button[data-primary] + button")!.click());
    host.querySelector<HTMLInputElement>("input[name=password]")!.value = "test-only-۰۱۲۳۴۵";
    await act(async () => host.querySelector("form")!.requestSubmit());
    host.querySelector<HTMLInputElement>("input[name=factor]")!.value = input;
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(direct).toHaveBeenLastCalledWith(expect.objectContaining({
      action: "confirm", value: "test-only-۰۱۲۳۴۵", factor: expected,
    }));
    expect(complete).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps the same attempt without randomUUID and clears the code only on successful resend", async () => {
  const direct = vi.fn().mockResolvedValueOnce("email").mockResolvedValueOnce("signInLimited")
    .mockResolvedValueOnce("email").mockResolvedValue("cancelled");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  vi.useFakeTimers();
  try {
    await act(async () => root.render(createElement(AccountLoginForm, { direct, complete: vi.fn() })));
    expect(host.querySelector("a")?.href).toMatch(/^https:\/\/startupbot.ai\/[^/]+\/terms\/$/);
    await enterAddress(host);
    await act(async () => host.querySelector<HTMLButtonElement>("button[data-primary]")!.click());
    expect(direct).toHaveBeenCalledWith(expect.objectContaining({
      action: "email", attempt: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    }));
    const code = host.querySelector<HTMLInputElement>("input[name=otp]")!;
    code.value = "01234567";
    act(() => { vi.advanceTimersByTime(60001); });
    const resend = host.querySelector<HTMLButtonElement>("button[type=submit] + button")!;
    await act(async () => resend.click());
    expect(code.value).toBe("01234567");
    await act(async () => resend.click());
    expect(code.value).toBe("");
    expect(direct).toHaveBeenCalledTimes(3);
    expect(new Set(direct.mock.calls.map(([input]) => input.attempt)).size).toBe(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["direct", "legacy"])("allows early code entry and waits for delivery in %s sign-in", async mode => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const delivery = Promise.withResolvers<string>();
  const interrupted = Promise.withResolvers<string>();
  const retry = Promise.withResolvers<string>();
  vi.useFakeTimers();
  const direct = vi.fn().mockReturnValueOnce(delivery.promise).mockResolvedValue("ok");
  const sendCode = vi.fn().mockReturnValueOnce(delivery.promise);
  const verifyCode = vi.fn().mockResolvedValue("ok");
  const complete = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(createElement(EmailCodeForm, {
      direct: mode === "direct" ? direct : undefined, sendCode, verifyCode, complete,
    })));
    await enterAddress(host);
    if (mode === "direct") act(() => host.querySelector<HTMLButtonElement>("button[data-primary]")!.click());
    const code = host.querySelector<HTMLInputElement>('input[name="otp"]')!;
    expect(document.activeElement).toBe(code);
    expect(code.readOnly).toBe(false);
    expect(host.querySelector('[role="status"]')).toBeTruthy();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(code, "01234567");
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const button of host.querySelectorAll("button")) expect(button.disabled).toBe(true);
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(direct.mock.calls.length + sendCode.mock.calls.length).toBe(1);
    expect(verifyCode).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    await act(async () => delivery.resolve(mode === "direct" ? "email" : "ok"));
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(document.activeElement).toBe(code);
    expect(code.value).toBe("01234567");
    act(() => { vi.advanceTimersByTime(60001); });
    (mode === "direct" ? direct : sendCode).mockReturnValueOnce(interrupted.promise).mockReturnValueOnce(retry.promise);
    const resend = [...host.querySelectorAll("button")].at(-1)!;
    const edit = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(code, value);
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => resend.click());
    edit("3");
    edit("");
    await act(async () => interrupted.resolve(mode === "direct" ? "signInLimited" : "limited"));
    expect(code.value).toBe("");
    edit("12");
    act(() => resend.click());
    expect(code.value).toBe("");
    edit(code.value + "87654321");
    await act(async () => retry.resolve(mode === "direct" ? "email" : "ok"));
    expect(code.value).toBe("87654321");
    await act(async () => host.querySelector("form")!.requestSubmit());
    if (mode === "direct") expect(direct).toHaveBeenLastCalledWith(expect.objectContaining({ action: "confirm", value: "87654321" }));
    else expect(verifyCode).toHaveBeenCalledWith("qa@example.test", "87654321");
    expect(complete).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["signInLimited", "verification", "offline"])("allows a clean retry when delivery fails with %s", async failure => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const direct = vi.fn().mockResolvedValue("cancelled");
  if (failure === "offline") direct.mockRejectedValueOnce(new Error("offline"));
  else direct.mockResolvedValueOnce(failure);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(createElement(AccountLoginForm, { direct, complete: vi.fn() })));
    await enterAddress(host);
    await act(async () => host.querySelector<HTMLButtonElement>("button[data-primary]")!.click());
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(host.querySelector("input[name=otp]")).toBeNull();
    expect(host.querySelector<HTMLButtonElement>("button[data-primary]")!.disabled).toBe(false);
    act(() => host.querySelector<HTMLButtonElement>("button")!.click());
    expect(host.querySelector<HTMLInputElement>("input[name=email]")!.value).toBe("qa@example.test");
    expect(direct).toHaveBeenLastCalledWith({ action: "cancel", attempt: direct.mock.calls[0][0].attempt });
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
