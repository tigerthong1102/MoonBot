import {changeReview, emptyReview, validReview} from "../../shared/workspace-review.ts";

export function reviewTransaction(storage, change) {
  return storage.transaction(async tx => {
    const key = "workspace-review/v1";
    const stored = await tx.get(key);
    const current = stored ?? emptyReview();
    if (!validReview(current)) return { status:503, error:"review_unavailable" };
    if (change === undefined) {
      if (stored === undefined) await tx.put(key, current);
      return { status:200, review:current };
    }
    const result = changeReview(current, change);
    if (result.status === 200) await tx.put(key, result.review);
    return result;
  });
}
