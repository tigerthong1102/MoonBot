// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/renderer/src/components/bots/bot-pins.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
export type BotPins = { keys: readonly string[]; folded: boolean; sharedOrder?: true };
export const EMPTY_PINS: BotPins = { keys: [], folded: false };
export const botKey = (id: string) => "bot:" + id;
export const groupKey = (id: string) => "group:" + id;
export const folderKey = (name: string) => "folder:" + name;

export function parsePins(raw: string | null): BotPins | null {
  if (raw === null) return EMPTY_PINS;
  try {
    const { keys, folded, sharedOrder } = JSON.parse(raw);
    if (Array.isArray(keys) && keys.every((key: unknown) => typeof key === "string" && /^(bot|group|folder):.+/.test(key))) {
      return { keys: [...new Set<string>(keys)], folded: folded === true, ...(sharedOrder === true && { sharedOrder: true as const }) };
    }
  } catch {}
  return null;
}

export function arrangePins(saved: BotPins, bots: readonly string[], groups: readonly string[], folders: readonly string[]) {
  const byId = new Set([...bots.map(botKey), ...groups.map(groupKey), ...folders.map(folderKey)]);
  const keys = [...new Set([...saved.keys, ...bots.map(botKey)])];
  const listed = keys.filter(key => byId.has(key));
  const own = new Set(listed);
  // A shared ordering uses the reorderable list even when every visible pin is a bot.
  // Only IDs supplied by the current server roster can enter listed.
  const mixed = listed.length > 0 && (saved.sharedOrder === true || listed.some(key => !key.startsWith("bot:")));
  return { keys, listed, own, mixed };
}

export function moveBotPin(keys: readonly string[], listed: readonly string[], id: string, to: number): readonly string[] {
  if (!listed.includes(id) || !Number.isInteger(to) || to < 0 || to >= listed.length) return keys;
  const next = listed.filter(key => key !== id);
  next.splice(to, 0, id);
  const shown = new Set(listed);
  const order = keys.filter(key => shown.has(key));
  if (order.length !== listed.length || order.some((key, i) => listed[i] !== key)) return keys;
  let index = 0;
  return keys.map(key => shown.has(key) ? next[index++]! : key);
}
