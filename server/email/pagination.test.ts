import { beforeEach, describe, expect, it, vi } from "vitest";

import { listMessages, nextInboxArrival, openGuard } from "./client.ts";
import type { EmailAccount } from "./store.ts";

const imap = vi.hoisted(() => ({
  search: vi.fn(),
  mailbox: { exists: 5, uidValidity: 7n, uidNext: 5 },
  fetch: vi.fn(),
  release: vi.fn(),
  logout: vi.fn(async () => {}),
}));

vi.mock("imapflow", () => ({
  ImapFlow: class {
    mailbox = imap.mailbox;
    on() {}
    async connect() {}
    async getMailboxLock() { return { release: imap.release }; }
    search = imap.search;
    fetch = imap.fetch;
    logout = imap.logout;
    close() {}
  },
}));

const account: EmailAccount = {
  address: "test@example.net", username: "test", password: "fixture-only", connectedAt: 0,
  imap: { host: "imap.example.net", port: 993, secure: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(imap.mailbox, { exists: 5, uidValidity: 7n, uidNext: 5 });
  imap.search.mockReset().mockResolvedValue([1, 2, 3, 4]);
  imap.fetch.mockImplementation(async function* (uids: number[]) {
    for (const uid of uids) yield { uid, envelope: { subject: `Message ${uid}` }, flags: new Set() };
  });
});

describe("Email pagination", () => {
  it("starts at the current UIDNEXT, skips deleted UIDs and never fetches message headers for a wake", async () => {
    const start = await nextInboxArrival(account, openGuard);
    expect(start).toEqual({ cursor: { validity: "7", next: 5 } });
    expect(imap.search).not.toHaveBeenCalled();
    imap.mailbox.uidNext = 1_000;
    imap.search.mockResolvedValue([10, 7, 4]);
    const one = await nextInboxArrival(account, openGuard, start.cursor);
    expect(one).toEqual({ cursor: { validity: "7", next: 8 }, uid: 7 });
    expect(imap.search).toHaveBeenCalledWith({ uid: "5:504" }, { uid: true });
    imap.mailbox.uidValidity = 8n;
    await expect(nextInboxArrival(account, openGuard, one.cursor)).rejects.toThrow("inbox changed");
    expect(imap.fetch).not.toHaveBeenCalled();
  });
  it.each([false, undefined])("retries a refused IMAP search (%s) and only skips a successful empty range", async refusal => {
    const start = await nextInboxArrival(account, openGuard);
    imap.mailbox.uidNext = 1_000;
    imap.search.mockResolvedValueOnce(refusal).mockResolvedValueOnce([8]).mockResolvedValueOnce([]);
    const refused = await nextInboxArrival(account, openGuard, start.cursor);
    expect(refused).toEqual({ cursor: { validity: "7", next: 5 } });
    const recovered = await nextInboxArrival(account, openGuard, refused.cursor);
    expect(recovered).toEqual({ cursor: { validity: "7", next: 9 }, uid: 8 });
    expect(await nextInboxArrival(account, openGuard, recovered.cursor)).toEqual({ cursor: { validity: "7", next: 509 } });
    expect(imap.search.mock.calls.map(([query]) => query.uid)).toEqual(["5:504", "5:504", "9:508"]);
    expect(imap.fetch).not.toHaveBeenCalled();
    expect(imap.release).toHaveBeenCalledTimes(4);
    expect(imap.logout).toHaveBeenCalledTimes(4);
  });
  it("ends at UID 1 without asking the server for the invalid range 1:0", async () => {
    imap.search.mockRejectedValue(new Error("Invalid UID sequence 1:0"));
    await expect(listMessages(account, openGuard, { mailbox: "INBOX", limit: 20, beforeUid: 1 }))
      .resolves.toEqual({ total: 5, messages: [] });
    expect(imap.search).not.toHaveBeenCalled();
    expect(imap.fetch).not.toHaveBeenCalled();
    expect(imap.release).toHaveBeenCalledOnce();
    expect(imap.logout).toHaveBeenCalledOnce();
  });

  it("still searches older UIDs and returns the newest matching messages first", async () => {
    const page = await listMessages(account, openGuard, { mailbox: "INBOX", limit: 2, beforeUid: 5 });
    expect(imap.search).toHaveBeenCalledWith({ uid: "1:4" }, { uid: true });
    expect(imap.fetch.mock.calls[0][0]).toEqual([3, 4]);
    expect(page.total).toBe(5);
    expect(page.messages.map((message) => message.uid)).toEqual([4, 3]);
    expect(imap.release).toHaveBeenCalledOnce();
    expect(imap.logout).toHaveBeenCalledOnce();
  });

  it("returns an empty older page when the first existing UID is above 1", async () => {
    imap.search.mockResolvedValue([]);
    await expect(listMessages(account, openGuard, { mailbox: "INBOX", limit: 20, beforeUid: 4 }))
      .resolves.toEqual({ total: 5, messages: [] });
    expect(imap.search).toHaveBeenCalledWith({ uid: "1:3" }, { uid: true });
    expect(imap.release).toHaveBeenCalledOnce();
    expect(imap.logout).toHaveBeenCalledOnce();
  });
});
