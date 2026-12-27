// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { checkHuman } from "./account-human-check";

for (const fail of [false, true]) {
  it("keeps the check out of the login form and accepts only the issuer frame " + (fail ? "error" : "proof"), async () => {
    const host = document.createElement("div");
    // Leave the host detached. No network requests or external scripts run.
    const controller = new AbortController();
    try {
      const result = checkHuman(host, controller.signal, "Sign in");
      const frame = host.querySelector("iframe")!;
      expect(frame.hidden).toBe(true);
      expect(frame.tabIndex).toBe(-1);
      const issuer = new URL(frame.src).origin;
      const source = {} as Window;
      Object.defineProperty(frame, "contentWindow", { value: source });
      const send = (origin: string, sender: Window, data: object) =>
        window.dispatchEvent(new MessageEvent("message", { origin, source: sender, data }));
      send("https://unrelated.invalid", source, { accountCheck: "unrelated" });
      send(issuer, window, { accountCheckFailed: true });
      expect(host.childElementCount).toBe(1);
      send(issuer, source, fail ? { accountCheckFailed: true } : { accountCheck: "fixture" });
      if (fail) await expect(result).rejects.toThrow("verification");
      else await expect(result).resolves.toBe("fixture");
      expect(host.childElementCount).toBe(0);
    } finally { controller.abort(); host.remove(); }
  });
}
