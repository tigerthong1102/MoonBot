// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ZaloSandbox } from "./ZaloSandbox";

afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); });

it("tries both preconfigured channels without credentials, network, storage or cross-channel state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("vi");
  const network = vi.fn(() => { throw Error("unexpected network access"); });
  vi.stubGlobal("fetch", network);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find(el => el.textContent === label)!;
  const click = async (label: string) => {
    const control = button(label);
    expect(control?.disabled, label).toBe(false);
    await act(async () => {
      if (control.type === "submit") control.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      else control.click();
    });
  };
  const type = async (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const initialStorage = [JSON.stringify(localStorage), JSON.stringify(sessionStorage)];
  try {
    await act(async () => root.render(createElement(ZaloSandbox)));
    expect(host.querySelector("textarea")).toBeNull();
    await click("Thử Zalo Bot");
    expect(host.querySelector<HTMLInputElement>("input[type=password]")).toBeNull();
    expect(host.querySelector("textarea")?.value).toContain("18 giờ");
    await click("Xem lại nội dung cuối");
    expect(host.querySelector('[data-zalo-reply="delivered"]')).toBeNull();
    await click("Sửa bản nháp");
    await type(host.querySelector("textarea")!, "Mở đến 19 giờ");
    await click("Thử Zalo OA");
    await click("Thử Zalo Bot");
    expect(host.querySelector("textarea")!.value).toBe("Mở đến 19 giờ");
    await type(host.querySelector("input")!, "Câu hỏi khác");
    expect(button("Nhắn như khách").disabled).toBe(true);
    await click("Xem lại nội dung cuối");
    await click("Duyệt và gửi thử");
    expect(host.querySelector('[data-zalo-reply="delivered"]')?.textContent).toBe("Mở đến 19 giờ");
    expect(button("Duyệt và gửi thử")).toBeUndefined();
    await type(host.querySelector("input")!, "<b>Mua trà</b>");
    await click("Nhắn như khách");
    expect(host.querySelector("blockquote")?.textContent).toBe("<b>Mua trà</b>");
    expect(host.querySelector("b")).toBeNull();
    expect(host.querySelector("[data-trial-answer]")?.textContent).toBe("Mở đến 19 giờ");
    expect(host.querySelector('[data-zalo-reply="delivered"]')).toBeNull();
    await click("Thử Zalo OA");
    expect(host.textContent).not.toContain("Mua trà");
    expect(host.textContent).toContain("Đã duyệt người gửi");
    await click("Thử hỏi giao hàng");
    await click("Xem lại nội dung cuối");
    await click("Duyệt và gửi thử");
    expect(host.querySelector('[data-zalo-reply="delivered"]')?.textContent).toContain("14 giờ");
    await click("Đóng bản thử");
    expect(host.querySelector("blockquote")).toBeNull();
    expect(network).not.toHaveBeenCalled();
    expect([JSON.stringify(localStorage), JSON.stringify(sessionStorage)]).toEqual(initialStorage);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
