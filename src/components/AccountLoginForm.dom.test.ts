// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AccountLoginForm } from "./AccountLoginForm";

it("retains the code on rejected resend and clears it on delivery using the same attempt", async () => {
  const direct = vi.fn().mockResolvedValueOnce("email").mockResolvedValueOnce("signInLimited")
    .mockResolvedValueOnce("email").mockResolvedValue("cancelled");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  try {
    await act(async () => root.render(createElement(AccountLoginForm, { direct, complete: vi.fn() })));
    expect(host.querySelector("a")?.href).toMatch(/^https:\/\/startupbot.ai\/[^/]+\/terms\/$/);
    const email = host.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(email, "qa@example.test");
      email.dispatchEvent(new Event("input", { bubbles:true }));
    });
    await act(async () => host.querySelector("form")!.requestSubmit());
    await act(async () => host.querySelector<HTMLButtonElement>("button[data-primary]")!.click());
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
