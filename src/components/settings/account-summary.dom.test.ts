// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAccountSummary } from "./account-summary";

it("clears the Twin address on account change and ignores earlier profile reads", async () => {
  const previous = Object.getOwnPropertyDescriptor(window, "ogb");
  const host = document.createElement("div");
  const root = createRoot(host);
  const oldRead = Promise.withResolvers<{ email: string; twinHandle: string }>();
  const newRead = Promise.withResolvers<{ email: string; twinHandle: string }>();
  const profile = vi.fn().mockResolvedValueOnce({ email: "a@example.test", twinHandle: "first" })
    .mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
  let change = () => {};
  Object.defineProperty(window, "ogb", { configurable: true, value: { personalAccount: {
    profile, onChange(callback: () => void) { change = callback; return () => {}; },
  } } });
  function Probe() {
    const summary = useAccountSummary();
    return createElement("span", null, summary.twinHandle);
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(host.textContent).toBe("first");
    act(() => { window.dispatchEvent(new Event("focus")); });
    act(change);
    expect(host.textContent).toBe("");
    await act(async () => newRead.resolve({ email: "b@example.test", twinHandle: "second" }));
    await act(async () => oldRead.resolve({ email: "a@example.test", twinHandle: "first" }));
    expect(host.textContent).toBe("second");
  } finally {
    act(() => root.unmount());
    if (previous) Object.defineProperty(window, "ogb", previous);
    else Reflect.deleteProperty(window, "ogb");
  }
});
