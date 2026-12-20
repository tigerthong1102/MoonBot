// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { PhoneTwinGrant } from "./PhoneTwinGrant";

afterEach(() => vi.unstubAllGlobals());

it("shows each saved phone grant and submits its version with the owner's choice", async () => {
  const requests: object[] = [];
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe("/api/ai-twin/owner-phones/phone-1");
    if (init.method === "POST") requests.push(JSON.parse(String(init.body)));
    return Response.json({ scope: "scope", enabled: requests.length > 0, version: requests.length ? "next" : null });
  });
  vi.stubGlobal("fetch", fetch);
  setLocale("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(PhoneTwinGrant, { device: "phone-1", name: "Ada" })));
    const button = () => host.querySelector<HTMLButtonElement>('button[role="switch"]');
    await vi.waitFor(() => expect(button()?.getAttribute("aria-checked")).toBe("false"));
    expect(button()?.getAttribute("aria-label")).toContain("Ada");
    const detail = document.getElementById(button()!.getAttribute("aria-describedby") ?? "");
    expect(detail?.textContent).toContain("AI Twin stops using data from this phone");
    button()!.click();
    await vi.waitFor(() => expect(button()?.getAttribute("aria-checked")).toBe("true"));
    expect(requests).toEqual([{ scope: "scope", version: null, enabled: true }]);
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});
