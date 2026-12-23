export * from "../packages/phone-protocol/src/reactions.ts";

export function nextReaction<T extends string>(previous: T | undefined, emoji: T, on?: boolean): T | null {
  const kept = previous === emoji ? null : previous ?? null;
  return on === true || (on === undefined && previous !== emoji) ? emoji : kept;
}
