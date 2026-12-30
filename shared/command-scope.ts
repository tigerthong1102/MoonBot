import type { CommandAllowlistCandidate } from "./command-allowlist.ts";

/** Compare exact strings. A display match never grants execution or replaces server-side validation. */
export function sameCommandScope(left: CommandAllowlistCandidate, right: CommandAllowlistCandidate): boolean {
  return left.command === right.command && left.cwd === right.cwd && left.providerInstanceId === right.providerInstanceId;
}

export function commandScopePreview(rules: readonly CommandAllowlistCandidate[], candidate: CommandAllowlistCandidate) {
  if (rules.some(rule => sameCommandScope(rule, candidate))) return "saved";
  const similar = rules.filter(rule => rule.command === candidate.command);
  if (!similar.length) return "command";
  if (similar.some(rule => rule.providerInstanceId === candidate.providerInstanceId)) return "folder";
  if (similar.some(rule => rule.cwd === candidate.cwd)) return "provider";
  return "providerAndFolder";
}
