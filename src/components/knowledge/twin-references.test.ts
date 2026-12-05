import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/state/api";
import { browserRecord } from "@/lib/browser-records";
import { brainOwner, evidenceReader, matchingReference, type BrainPage, type BrainEvidence } from "./brain";
import { withCurrentBrainPage } from "./brain-erasure";
import { findReference, forgetReferences, grantReference } from "./twin-references";

vi.mock("@/state/api", () => ({ api: vi.fn() }));
vi.mock("@/lib/browser-records", () => ({ browserRecord: vi.fn() }));
vi.mock("./brain", async load => ({ ...await load<typeof import("./brain")>(), brainOwner: vi.fn(), evidenceReader: vi.fn() }));
vi.mock("./brain-erasure", () => ({ withCurrentBrainPage: vi.fn(), announceBrainChange: vi.fn() }));

const twin = { id: "twin", name: "Twin", revision: 1, paused: false, style: "", createdAt: 1, updatedAt: 1 };
const view = { twin, desktopForwardOnly: true, canReviewOwnerStyle: true };
const source = { kind: "document" as const, threadId: "t", path: "conversation.txt", digest: "a".repeat(64), start: 0 };
const page: BrainPage = { owner: "local", version: 1, approvedAt: 42, kind: "document", id: "page", source,
  title: "Biên bản", body: "Mai xác nhận lịch họp lúc 15 giờ." };
const evidence: BrainEvidence = { source, label: "conversation.txt", quote: "Mai: Họp lúc 15 giờ.", citations: [] };
const read = vi.fn<ReturnType<typeof evidenceReader>>();
const signal = new AbortController().signal;
const records = new Map<string, unknown>();

beforeEach(() => {
  records.clear(); vi.resetAllMocks();
  vi.mocked(api).mockResolvedValue(view);
  vi.mocked(brainOwner).mockResolvedValue("local");
  vi.mocked(evidenceReader).mockReturnValue(read);
  read.mockResolvedValue(evidence);
  vi.mocked(withCurrentBrainPage).mockResolvedValue(undefined);
  vi.stubGlobal("IDBKeyRange", { bound: (prefix: unknown[]) => ({ prefix }) });
  vi.mocked(browserRecord).mockImplementation(async (_mode, work) => {
    const matching = ({ prefix }: { prefix: string[] }) =>
      [...records.keys()].filter(k => k.startsWith(JSON.stringify(prefix).slice(0,-1) + ","));
    const store = {
      get: (key: string[]) => ({ result: records.get(JSON.stringify(key)) }),
      getAllKeys: (range: { prefix: string[] }, count: number) => ({ result: matching(range).slice(0,count).map(k => JSON.parse(k)) }),
      getAll: (range: { prefix: string[] }, count: number) => ({ result: matching(range).slice(0,count).map(k => records.get(k)) }),
      put: (value: unknown, key: string[]) => records.set(JSON.stringify(key), value),
      delete: (range: string[] | { prefix: string[] }) => {
        const keys = Array.isArray(range) ? [JSON.stringify(range)] : matching(range);
        for (const key of keys) records.delete(key);
        return { result: undefined };
      },
    };
    const request = work(store as unknown as IDBObjectStore);
    request.onsuccess?.call(request, {} as Event);
    return request.result;
  });
  records.set(JSON.stringify(["brain","local","page",1]), page);
});
afterEach(() => vi.unstubAllGlobals());

it("uses only an explicitly granted version and returns a cited answer without sending question or text to a provider", async () => {
  expect(await findReference(twin,"lich hop",signal)).toBeNull();
  await grantReference(page, signal, twin);
  expect(records.get(JSON.stringify(["twin-reference","twin","page"]))).toEqual({ id:"page", version:1 });
  expect(await findReference(twin,"lich hop",signal)).toEqual({page,evidence});
  expect(vi.mocked(api).mock.calls.every(([path,options]) => path === "/api/ai-twin" && !options?.body)).toBe(true);
  read.mockResolvedValue(null);
  expect(await findReference(twin,"lich hop",signal)).toBeNull();
  read.mockResolvedValue(evidence);
  await forgetReferences(twin, signal, page.id);
  expect(await findReference(twin,"lich hop",signal)).toBeNull();
});

it("rejects edited pages, owner changes, paused profiles and replacement Twin revisions", async () => {
  await grantReference(page, signal, twin);
  vi.mocked(withCurrentBrainPage).mockRejectedValueOnce(Error("changed"));
  expect(await findReference(twin,"lich hop",signal)).toBeNull();
  vi.mocked(brainOwner).mockResolvedValueOnce("another-account");
  await expect(findReference(twin,"lich hop",signal)).rejects.toThrow();
  for (const next of [{ ...view, twin:{ ...twin, paused:true } }, { ...view, desktopForwardOnly:false }, { ...view, twin:{...twin,revision:2} }]) {
    vi.mocked(api).mockResolvedValueOnce(next);
    await expect(findReference(twin,"lich hop",signal)).rejects.toThrow();
  }
});

it("bounds grants and keeps the underlying Second Brain page after disconnecting every reference", async () => {
  for (let n=0; n<12; n++) await grantReference({...page,id:String(n)},signal,twin);
  await expect(grantReference(page,signal,twin)).rejects.toThrow("reference_limit");
  await forgetReferences(twin,signal);
  expect([...records.values()]).toEqual([page]);
});


it("requires a unique complete keyword match and abstains on unsupported negative questions", () => {
  const item = { page, evidence };
  expect(matchingReference([item], "lich hop")).toBe(item);
  for (const question of ["thanh toán", "lịch hóa đơn", "Họ", "Mai không họp?", "Mai never meets", "Mai didn’t meet", "não marca", ""]) {
    expect(matchingReference([item], question)).toBeNull();
  }
  const portuguese = { ...item, page: { ...page, title: "Reunião no escritório" } };
  expect(matchingReference([portuguese], "reunião no escritório", "pt-br")).toBe(portuguese);
  expect(matchingReference([portuguese], "não", "pt-br")).toBeNull();
  const english = { ...item, page: { ...page, title: "No meeting" } };
  expect(matchingReference([english], "no meeting", "en")).toBeNull();
  expect(matchingReference([item, { ...item, page: { ...page, id: "other" } }], "mai")).toBeNull();
});
