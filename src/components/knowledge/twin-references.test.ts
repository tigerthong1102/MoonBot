import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/state/api";
import { browserRecord } from "@/lib/browser-records";
import { brainOwner, evidenceReader, matchingReference, type BrainPage, type BrainEvidence } from "./brain";
import { withCurrentBrainPage } from "./brain-erasure";
import { lookupSourceLesson, teachSourceLesson } from "./twin-source-lessons";
import { findReferences, forgetReferences, grantReference } from "./twin-references";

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
  vi.stubGlobal("IDBKeyRange", { bound: (lo: string[], hi: unknown[]) => ({ prefix: hi.slice(0,-1), after: lo[hi.length-1] }) });
  vi.mocked(browserRecord).mockImplementation(async (_mode, work) => {
    const matching = ({ prefix, after }: { prefix: string[]; after?: string }) =>
      [...records.keys()].filter(k => k.startsWith(JSON.stringify(prefix).slice(0,-1) + ",") && (!after || JSON.parse(k)[2] > after)).sort();
    const store = {
      get: (key: string[]) => ({ result: records.get(JSON.stringify(key)), set onsuccess(fn: () => void) { fn(); } }),
      openKeyCursor: (range: { prefix: string[] }) => {
        const keys = matching(range);
        let index = 0;
        let advance: () => void;
        return {
          get result() {
            return index < keys.length ? { primaryKey: JSON.parse(keys[index]!), continue() { index++; advance(); } } : null;
          },
          set onsuccess(callback: () => void) { advance = callback; advance(); },
        };
      },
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
  expect((await findReferences(twin,"lich hop",signal)).match).toBeNull();
  await grantReference(page, signal, twin);
  expect(records.get(JSON.stringify(["twin-reference","twin","page"]))).toEqual({ id:"page", version:1 });
  expect((await findReferences(twin,"lich hop",signal)).match).toEqual({page,evidence});
  expect(vi.mocked(api).mock.calls.every(([path,options]) => path === "/api/ai-twin" && !options?.body)).toBe(true);
  read.mockResolvedValue(null);
  expect((await findReferences(twin,"lich hop",signal)).match).toBeNull();
  read.mockResolvedValue(evidence);
  await forgetReferences(twin, signal, page.id);
  expect((await findReferences(twin,"lich hop",signal)).match).toBeNull();
});

it("rejects edited pages, owner changes, paused profiles and replacement Twin revisions", async () => {
  await grantReference(page, signal, twin);
  vi.mocked(withCurrentBrainPage).mockRejectedValueOnce(Error("changed"));
  expect((await findReferences(twin,"lich hop",signal)).match).toBeNull();
  vi.mocked(brainOwner).mockResolvedValueOnce("another-account");
  await expect(findReferences(twin,"lich hop",signal)).rejects.toThrow();
  for (const next of [{ ...view, twin:{ ...twin, paused:true } }, { ...view, desktopForwardOnly:false }, { ...view, twin:{...twin,revision:2} }]) {
    vi.mocked(api).mockResolvedValueOnce(next);
    await expect(findReferences(twin,"lich hop",signal)).rejects.toThrow();
  }
});

it("pages over live grants by key and rechecks consent, revision and session on each continuation", async () => {
  async function add(id: string) {
    const stored = { ...page, id, title: "ref" + id };
    records.set(JSON.stringify(["brain","local",id,1]), stored);
    await grantReference(stored, signal, twin);
  }
  for (let n=0; n<27; n++) await add(String(n).padStart(2, "0"));
  read.mockClear();
  const first = await findReferences(twin,"ref25",signal);
  expect(first).toEqual({match:null, next:"11"});
  expect(read).toHaveBeenCalledTimes(12);
  await forgetReferences(twin,signal,"11");
  await forgetReferences(twin,signal,"12");
  await add("00b");
  await add("17b");
  vi.mocked(brainOwner).mockResolvedValueOnce("other");
  await expect(findReferences(twin,"ref25",signal,first.next)).rejects.toThrow();
  const second = await findReferences(twin,"ref25",signal,first.next);
  expect(second).toEqual({match:null, next:"23"});
  expect((await findReferences(twin,"ref25",signal,second.next)).match?.page.id).toBe("25");
  await forgetReferences(twin,signal,"25");
  expect((await findReferences(twin,"ref25",signal,second.next)).match).toBeNull();
  await forgetReferences(twin,signal);
  expect(await findReferences(twin,"ref01",signal)).toEqual({match:null, next:undefined});
  expect(records.get(JSON.stringify(["brain","local","25",1]))).toBeDefined();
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


it("binds an owner-confirmed exact Q&A to the live granted page and selected words", async () => {
  await grantReference(page, signal, twin);
  const question = "Khi nào họp?", words = "Họp lúc 15 giờ.";
  await expect(teachSourceLesson(twin,page,question,words,false,signal)).rejects.toThrow();
  await expect(teachSourceLesson(twin,page,question,"Not in the source",true,signal)).rejects.toThrow();
  await teachSourceLesson(twin,page,question,words,true,signal);
  const stored = [...records].filter(([key]) => !key.startsWith('["brain",'));
  expect(JSON.stringify(stored)).not.toContain(words);
  expect(JSON.stringify(stored)).not.toContain(question);
  expect((await lookupSourceLesson(twin," KHI   NÀO HỌP? ",signal))?.text).toBe(words);
  expect(await lookupSourceLesson(twin,"Khi nào nghỉ?",signal)).toBeNull();
  read.mockResolvedValueOnce(null);
  expect(await lookupSourceLesson(twin,question,signal)).toBeNull();
  vi.mocked(withCurrentBrainPage).mockRejectedValueOnce(Error("page_changed"));
  await expect(lookupSourceLesson(twin,question,signal)).rejects.toThrow("page_changed");
  vi.mocked(brainOwner).mockResolvedValueOnce("other-owner");
  await expect(lookupSourceLesson(twin,question,signal)).rejects.toThrow();
  await forgetReferences(twin,signal,page.id);
  await grantReference(page,signal,twin);
  expect(await lookupSourceLesson(twin,question,signal)).toBeNull();
});

it("replaces an exact question and keeps the newer page's answer when the older page is revoked", async () => {
  const second = {...page,id:"other-page"};
  records.set(JSON.stringify(["brain","local",second.id,1]),second);
  for (const selected of [page, second]) {
    await grantReference(selected,signal,twin);
    await teachSourceLesson(twin,selected,"When?",selected === page ? "15" : "15 giờ",true,signal);
  }
  await forgetReferences(twin,signal,page.id);
  expect((await lookupSourceLesson(twin,"When?",signal))?.text).toBe("15 giờ");
  await teachSourceLesson(twin,second,"Lúc nào?","15 giờ",true,signal);
  expect((await lookupSourceLesson(twin,"When?",signal))?.text).toBe("15 giờ");
  await forgetReferences(twin,signal);
  expect(await lookupSourceLesson(twin,"When?",signal)).toBeNull();
  expect(await lookupSourceLesson(twin,"Lúc nào?",signal)).toBeNull();
});

it("keeps a deleted, revised or ungranted page from being substituted by identical content on another page", async () => {
  await grantReference(page,signal,twin);
  await teachSourceLesson(twin,page,"Giờ họp?", "15 giờ",true,signal);
  const original = JSON.stringify(["brain","local",page.id,page.version]);
  const copy = {...page,id:"identical-import"};
  records.set(JSON.stringify(["brain","local",copy.id,copy.version]),copy);
  await grantReference(copy,signal,twin);
  records.delete(original);
  expect(await lookupSourceLesson(twin,"Giờ họp?",signal)).toBeNull();
  records.set(original,page);
  vi.mocked(withCurrentBrainPage).mockRejectedValueOnce(Error("page_changed"));
  await expect(lookupSourceLesson(twin,"Giờ họp?",signal)).rejects.toThrow("page_changed");
  const updated = {...page,version:2};
  records.set(JSON.stringify(["brain","local",updated.id,2]),updated);
  await grantReference(updated,signal,twin);
  expect(await lookupSourceLesson(twin,"Giờ họp?",signal)).toBeNull();
  await teachSourceLesson(twin,updated,"Giờ họp?", "15 giờ",true,signal);
  vi.mocked(brainOwner).mockResolvedValueOnce("local").mockResolvedValueOnce("switched-account");
  await expect(lookupSourceLesson(twin,"Giờ họp?",signal)).rejects.toThrow();
  vi.mocked(api).mockResolvedValueOnce({...view,twin:{...twin,id:"another-twin"}});
  await expect(lookupSourceLesson(twin,"Giờ họp?",signal)).rejects.toThrow();
});


it("keeps multiple Q&A per page, replaces only an exact duplicate and withdraws every answer of the removed page", async () => {
  await grantReference(page,signal,twin);
  await teachSourceLesson(twin,page,"Ai?","Mai",true,signal);
  await teachSourceLesson(twin,page,"Khi nào?","15",true,signal);
  await teachSourceLesson(twin,page,"Khi nào?","15 giờ",true,signal);
  expect((await lookupSourceLesson(twin,"Ai?",signal))?.text).toBe("Mai");
  expect((await lookupSourceLesson(twin,"Khi nào?",signal))?.text).toBe("15 giờ");
  await forgetReferences(twin,signal,page.id);
  expect([...records.keys()]).toEqual([JSON.stringify(["brain","local","page",1])]);
  await grantReference(page,signal,twin);
  expect(await lookupSourceLesson(twin,"Ai?",signal)).toBeNull();
  expect(await lookupSourceLesson(twin,"Khi nào?",signal)).toBeNull();
});
