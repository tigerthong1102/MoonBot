// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TraceView } from "./TraceView";

const hooks = vi.hoisted(() => ({ fetch: vi.fn(), refresh: () => {} }));
vi.mock("@/lib/live-events", () => ({
  listenLiveFrames: ({ onMissedFrames }: { onMissedFrames: () => void }) => {
    hooks.refresh = onMissedFrames;
    return () => { hooks.refresh = () => {}; };
  },
}));
vi.mock("@/lib/usage-trace", () => ({ fetchTrace: hooks.fetch }));
vi.mock("./TraceWaterfall", () => ({ TraceWaterfall: () => "Active run" }));
afterEach(() => { vi.unstubAllGlobals(); hooks.fetch.mockReset(); });

it.each([401, 403, 404])("removes a previously visible trace on %i and ignores stale refreshes", async status => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const detail = { root: { running: true } };
  let resume!: () => void;
  const slow = new Promise(resolve => { resume = () => resolve(detail); });
  hooks.fetch.mockResolvedValueOnce(detail).mockReturnValueOnce(slow)
    .mockRejectedValueOnce(Object.assign(new Error(String(status)), { status }));
  try {
    await act(async () => root.render(createElement(TraceView, { id: "sample" })));
    expect(host.textContent).toBe("Active run");
    await act(async () => { hooks.refresh(); hooks.refresh(); });
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => resume());
    expect(host.textContent).not.toContain("Active run");
    expect(hooks.fetch).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
  }
});
