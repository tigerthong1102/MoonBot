// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { notifyReviewSaved, observeReview } from "./review-updates";

it("broadcasts a content-free hint, refuses data and stops listening when closed", () => {
  const messages: unknown[] = [];
  const receivers = new Set<Channel>();
  class Channel {
    constructor() { receivers.add(this); }
    onmessage?: (message: { data: unknown }) => void;
    postMessage(data: unknown) {
      messages.push(data);
      for (const other of receivers) if (other !== this) other.onmessage?.({ data });
    }
    close() { receivers.delete(this); }
  }
  vi.stubGlobal("BroadcastChannel", Channel);
  const reload = vi.fn();
  const close = observeReview(reload);
  try {
    notifyReviewSaved();
    expect(messages).toEqual([null]);
    expect(reload).not.toHaveBeenCalled(); // the shelf has its own save response
    notifyReviewSaved(true); // a browser annotation also updates this window, once
    expect(reload).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([null, null]);
    expect(receivers.size).toBe(1);
    const sender = new Channel();
    sender.postMessage({ notes: ["wrong account"] });
    expect(reload).toHaveBeenCalledTimes(1);
    const sibling = vi.fn();
    const closeSibling = observeReview(sibling);
    sender.postMessage(null);
    expect(sibling).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(2);
    closeSibling();
    sender.close();
    close();
    expect(receivers.size).toBe(0);
    notifyReviewSaved(true);
    expect(reload).toHaveBeenCalledTimes(2);
  } finally { close(); vi.unstubAllGlobals(); }
});
