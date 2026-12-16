// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { loadLocale, setLocale } from "@/lib/i18n";
import { EmailCodeForm } from "./EmailCodeForm";

it.each([["vi", "Thư rác", "mã mới nhất"], ["en", "spam folder", "latest one"]])(
  "describes where to find the latest code in %s only when entering a code",
  async (locale, spam, latest) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const sendCode = vi.fn().mockResolvedValue("ok");
    try {
      await loadLocale(locale);
      await act(async () => root.render(createElement(EmailCodeForm, { sendCode, verifyCode: vi.fn(), complete: vi.fn() })));
      expect(host.textContent).not.toContain(spam);
      const email = host.querySelector<HTMLInputElement>('input[name="email"]')!;
      const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
      act(() => {
        value.set!.call(email, "test@example.test");
        email.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => host.querySelector("form")!.requestSubmit());
      expect(sendCode).toHaveBeenCalledWith("test@example.test");
      const input = host.querySelector<HTMLInputElement>('input[name="otp"]')!;
      const help = document.getElementById(input.getAttribute("aria-describedby")!);
      expect(help?.textContent).toContain(spam);
      expect(help?.textContent).toContain(latest);
      expect(document.activeElement).toBe(input);
      act(() => host.querySelector<HTMLButtonElement>('button[type="button"]')!.click());
      expect(host.textContent).not.toContain(spam);
      expect(sendCode).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
      setLocale("en");
    }
  },
);
