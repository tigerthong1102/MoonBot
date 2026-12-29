// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { copyText } from "@/lib/clipboard-write";
import { ConnectionDetail } from "./ConnectionDetail";

vi.mock("@/lib/clipboard-write", () => ({ copyText: vi.fn().mockResolvedValue("copied"), WEB_WRITE_TIMEOUT_MS: 3000 }));

it("copies the full pairing address without changing whether it is displayed", async () => {
  const host = document.createElement("form");
  document.body.append(host);
  const root = createRoot(host);
  const value = "studio-long-name-for-wrap.example.invalid:8799";
  try {
    flushSync(() => root.render(createElement(ConnectionDetail, { label: "Pairing address", value })));
    const [reveal, copy] = host.querySelectorAll("button");
    expect(host.textContent).not.toContain(value);
    expect(reveal.getAttribute("aria-expanded")).toBe("false");
    expect(copy.getAttribute("aria-label")).toContain("Pairing address");
    expect([reveal.type, copy.type]).toEqual(["button", "button"]);
    copy.click();
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledWith(value));
    expect(host.textContent).not.toContain(value);
    flushSync(() => reveal.click());
    expect(host.querySelector('[dir="ltr"]')?.textContent).toBe(value);
    expect(reveal.getAttribute("aria-expanded")).toBe("true");
    flushSync(() => reveal.click());
    expect(host.textContent).not.toContain(value);
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});
