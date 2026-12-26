// Modified for StartupBot.
import { isSkillName } from "../../shared/skill-md.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import type { BotRecord, Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const INSTALLED_SKILLS_LIMIT = 500;
type SkillFact = { name: string; enabled: boolean };

/** Closed data projection: never return descriptions, source, path, file hash,
 * arbitrary instructions, staged drafts, or the unassigned library pool. */
export function installedSkillsSummary(botId: string, listing: readonly SkillFact[]) {
  const seen = new Map<string, SkillFact>();
  for (const skill of listing) {
    if (typeof skill.name !== "string" || !isSkillName(skill.name) || typeof skill.enabled !== "boolean" || seen.has(skill.name)) continue;
    seen.set(skill.name, { name: skill.name, enabled: skill.enabled });
  }
  const sorted = [...seen.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { botId, skills: sorted.slice(0, INSTALLED_SKILLS_LIMIT), truncated: sorted.length > INSTALLED_SKILLS_LIMIT };
}

export interface NativeSkillsSummaryDeps {
  localAvailable: boolean;
  store: Pick<Store, "bot">;
  visibleBot(auth: RequestAuth, botId: string): boolean;
  listInstalledBotSkills(bot: BotRecord): readonly SkillFact[];
}

export function createNativeSkillsSummaryRoutes(deps: NativeSkillsSummaryDeps): RouteHandler {
  return async ({ res, path, method, url, auth, json }) => {
    const match = /^\/api\/bots\/([\w-]+)\/skills-summary$/.exec(path);
    if (!match) return PASS;
    res.setHeader("cache-control", "private, no-store");
    if (method !== "GET") return json(res, 405, { error: "Read only" });
    if (!deps.localAvailable || auth.kind !== "loopback" || !auth.companionDevice || !auth.scopes.includes("admin") || !ownerOrAdmin(auth)) {
      return json(res, 403, { error: "Installed skills require a paired desktop" });
    }
    // No thread, project, folder or capability parameters.
    if (url.search !== "") return json(res, 400, { error: "Choose one bot" });
    const bot = deps.store.bot(match[1]!);
    if (!bot || bot.hidden || bot.movedTo || !deps.visibleBot(auth, bot.id)) return json(res, 404, { error: "no such bot" });
    try {
      return json(res, 200, installedSkillsSummary(bot.id, deps.listInstalledBotSkills(bot)));
    } catch {
      // I/O errors may carry sensitive local paths; never relay them.
      return json(res, 503, { error: "Installed skills are unavailable" });
    }
  };
}
