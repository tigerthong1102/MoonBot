// Only independently reviewed, dated model snapshots belong here. Operator configuration cannot add one.
const reviewed = Object.freeze([]);

export function reviewedOpenAISpec(model,revision,project) {
  const matches = reviewed.filter(spec => spec.model === model && spec.revision === revision && spec.project === project);
  return matches.length === 1 ? matches[0] : undefined;
}
