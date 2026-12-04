// Only independently reviewed, dated model snapshots belong here. Operator configuration cannot add one.
const reviewed = Object.freeze([]);

export function reviewedOpenAISpec(model,revision) {
  return reviewed.find(spec => spec.model === model && spec.revision === revision);
}
