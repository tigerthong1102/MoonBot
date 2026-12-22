import {digest} from "./ledger.mjs";

// Only a separately verified private build can pin this account project.
// Never accept a project fingerprint, price or validity window from a request or env.
const pilotProjectDigest = "";
export function personalSnapshot(model, revision, project, approvedDigest) {
  if (model !== "gpt-4o-mini-2024-07-18" || revision !== "personal-4om-v1" ||
      typeof project !== "string" || !approvedDigest || digest(project) !== approvedDigest) return;
  return Object.freeze({model, revision, project, tariff:"standard-4om-v1",
    tier:"default", currency:"USD", contextTokens:128000, maxOutput:1536,
    validFrom:Date.UTC(2026,11,21), expiresAt:Date.UTC(2027,0,12),
    usdPerMillion:Object.freeze({input:"0.15",cached:"0.075",output:"0.60"})});
}

// Only independently reviewed, dated model snapshots belong here. Operator configuration cannot add one.
const reviewed = Object.freeze([]);

export function reviewedOpenAISpec(model,revision,project) {
  const pinned = personalSnapshot(model,revision,project,pilotProjectDigest);
  if (pinned) return pinned;
  const matches = reviewed.filter(spec => spec.model === model && spec.revision === revision && spec.project === project);
  return matches.length === 1 ? matches[0] : undefined;
}
