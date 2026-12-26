import { browserRecord } from "../lib/browser-records";
import { sha256Hex } from "../lib/sha256";
import { fields, type Source } from "./compare";
import type { Report } from "./report";
import { mergeReviewChanges, type ReviewChange } from "./review";

export interface ReviewFile { report: Report; changes: ReviewChange[]; checkpoint?: string }
export interface SavedReview { key: string; company: string; period: string; at: number }

export async function savedReviews(owner: string): Promise<SavedReview[]> {
  const prefix = "review-list:" + owner + ":";
  const list: SavedReview[] = await browserRecord("readonly", store => store.getAll(IDBKeyRange.bound(prefix, prefix + "\uffff")));
  return list.filter(item => item.key.startsWith("review:" + owner + ":")).sort((a, b) => b.at - a.at);
}

export async function loadSavedReview(key: string): Promise<ReviewFile | undefined> {
  const saved: ReviewFile | undefined = await browserRecord("readonly", store => store.get(key));
  return saved && { ...saved, changes: mergeReviewChanges(saved.changes) };
}

export async function reviewCheckpoint(left: Source, right: Source, leftHash: string, rightHash: string) {
  const identity = (source: Source, hash: string) => [hash, source.separator, fields.map(field => source.mapping[field])];
  return sha256Hex(new TextEncoder().encode(JSON.stringify([identity(left, leftHash), identity(right, rightHash)])));
}

function reviewHash(report: Report, checkpoint?: string) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(checkpoint ? [checkpoint, report] : report)));
}

export async function checkpointChanges(owner: string, report: Report, checkpoint: string) {
  const key = "review:" + owner + ":" + await reviewHash(report, checkpoint);
  const saved = await loadSavedReview(key);
  if (!saved || saved.checkpoint !== checkpoint || JSON.stringify(report) !== JSON.stringify(saved.report)) return [];
  return saved.changes;
}

export async function saveChanges(owner: string, report: Report, changes: ReviewChange[], checkpoint?: string): Promise<ReviewChange[]> {
  const hash = await reviewHash(report, checkpoint);
  const id = owner + ":" + hash;
  const key = "review:" + id;
  let merged: ReviewChange[] = [];
  await browserRecord("readwrite", store => {
    const request = store.get(key);
    request.onsuccess = () => {
      merged = mergeReviewChanges((request.result as ReviewFile | undefined)?.changes ?? [], changes);
      store.put({ report, changes: merged, ...(checkpoint ? { checkpoint } : {}) } satisfies ReviewFile, key);
      store.put({ key, company: report.company, period: report.period, at: Date.now() } satisfies SavedReview, "review-list:" + id);
    };
    return request;
  });
  return merged;
}
