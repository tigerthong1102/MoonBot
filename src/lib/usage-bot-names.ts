import { isPlaceId } from "../../shared/place-ids";

type NamedBot = { id: string; name: string; section?: string; hidden?: boolean };
const visible = new WeakMap<readonly NamedBot[], ReadonlyMap<string, string>>();
const archived = new WeakMap<readonly NamedBot[], ReadonlyMap<string, string>>();

// Use the same order as the phone directory, even if only one of two names occurs in a report.
export function usageBotNames(bots: readonly NamedBot[], roster: "active" | "archived" = "active"): ReadonlyMap<string, string> {
  const labels = roster === "active" ? visible : archived;
  const cached = labels.get(bots);
  if (cached) return cached;
  const groups = new Map<string, NamedBot[]>();
  for (const bot of bots) {
    if (Boolean(bot.hidden) !== (roster === "archived") || bot.id === "private" || isPlaceId(bot.id) || "placedFrom" in bot) continue;
    const key = bot.name.trim().toLowerCase();
    const group = groups.get(key);
    if (group) group.push(bot);
    else groups.set(key, [bot]);
  }
  const names = new Map<string, string>();
  for (const group of groups.values()) {
    group.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    group.forEach((bot, index) => names.set(bot.id, group.length === 1 ? bot.name :
      [bot.name, `#${index + 1}`, bot.section?.trim()].filter(Boolean).join(" · ")));
  }
  labels.set(bots, names);
  return names;
}
