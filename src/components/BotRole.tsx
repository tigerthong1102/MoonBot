// Modified for StartupBot.
import { chiefRole } from "@/lib/chief-role";
import { Crown } from "lucide-react";
import type { Bot } from "@/state/store";

export function distinctRole(bot: Pick<Bot, "title" | "name">): string {
  const title = bot.title.trim();
  return title.normalize().toLowerCase() === bot.name.trim().normalize().toLowerCase() ? "" : title;
}

// Avoid turning a role into a misleading model label. Qualify only colliding names.
export function botQualifiers(bots: readonly Pick<Bot, "id" | "name" | "title">[]) {
  const normalize = (value: string) => value.trim().normalize().toLowerCase();
  const groups = new Map<string, (typeof bots)[number][]>();
  const result = new Map<string, string>();
  for (const bot of bots) {
    const name = normalize(bot.name);
    const group = groups.get(name);
    if (group) group.push(bot);
    else groups.set(name, [bot]);
  }
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    const counts = new Map<string, number>();
    const roles = group.map(distinctRole);
    for (const role of roles) {
      const key = normalize(role);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    group.forEach((bot, index) => {
      const role = roles[index];
      const unique = role && counts.get(normalize(role)) === 1 && !/^#[0-9]+$/.test(role);
      result.set(bot.id, unique ? role : "#" + (index + 1));
    });
  }
  return result;
}

export function SidebarBotRole({ role }: { role: string }) {
  return (
    <span data-testid="bot-role" className="@container -ms-1.5 min-w-0 grow">
      <span title={role} className="block truncate ps-1.5 text-[13px] font-normal leading-[18px] text-ink-secondary @max-[3rem]:sr-only">
        <span className="sr-only">, </span>{role}
      </span>
    </span>
  );
}

export function ChatHeadRole({ bot }: { bot: Pick<Bot, "title" | "name" | "chiefOfStaff"> }) {
  const role = distinctRole(bot);
  const repeatsChiefBadge = bot.chiefOfStaff && role.toLocaleLowerCase() === chiefRole(bot).toLocaleLowerCase();
  if (!role || repeatsChiefBadge) return null;
  return (
    <span data-chathead-role className="flex min-w-0 max-w-fit grow basis-0">
      <span title={role} className="max-w-[16rem] truncate text-[13px] text-ink-secondary">{role}</span>
    </span>
  );
}

export function chiefOfStaffBadge(bot: Bot) {
  if (!bot.chiefOfStaff) return null;
  return (
    <span title={chiefRole(bot)} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-accent/12 px-2 py-0.5 text-[11px] font-medium text-accent @max-4xl/chathead:px-1.5">
      <Crown size={11} aria-hidden="true" /> <span className="@max-4xl/chathead:sr-only">{chiefRole(bot)}</span>
    </span>
  );
}
