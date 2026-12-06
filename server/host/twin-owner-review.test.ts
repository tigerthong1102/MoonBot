import { expect, it, vi } from "vitest";
import { ownerReviewer } from "./twin-owner-review.ts";

it("binds approval to one live private request and rejects replay, cancellation and missing ports", async () => {
  let receive!: (event: { data: unknown }) => void;
  const postMessage = vi.fn();
  const review = ownerReviewer({ on: (_, listener) => { receive = listener; }, postMessage });
  const controller = new AbortController();
  const first = review("first", controller.signal);
  const request = postMessage.mock.calls[0]![0];
  expect(request.payload).toBe("first");
  expect(await review("parallel", controller.signal)).toBe(false);
  receive({ data: { ...request, approved: true } });
  expect(await first).toBe(true);
  const second = review("second", controller.signal);
  receive({ data: { ...request, approved: true } });
  controller.abort();
  expect(await second).toBe(false);
  expect(await ownerReviewer()("missing", new AbortController().signal)).toBe(false);
});

it("expires and cancels outstanding review even if the main window never replies", async () => {
  vi.useFakeTimers();
  try {
    const postMessage = vi.fn();
    const review = ownerReviewer({ on: () => {}, postMessage });
    const result = review("fixture", new AbortController().signal);
    vi.advanceTimersByTime(120_000);
    expect(await result).toBe(false);
    expect(postMessage.mock.calls[1]![0]).toMatchObject({ id: postMessage.mock.calls[0]![0].id, cancel: true });
  } finally { vi.useRealTimers(); }
});
