import { isDefaultCeo } from "../shared/default-bot.ts";
import { rankSkills } from "../shared/skill-fit.ts";
import { isSkillName } from "../shared/skill-md.ts";
import { canUseMcpServer } from "../shared/tool-scope.ts";
import { mcpServerNameError, mcpServerProblemFor } from "./mcp-registry.ts";
import type { BotRecord } from "./store.ts";
import type { BundledSkill } from "./skill-library.ts";
import type { SkillListing } from "./skills.ts";

export interface WorkSources {
  skills?: (bot: BotRecord) => Pick<SkillListing, "name" | "description" | "enabled">[];
  bundled: readonly BundledSkill[];
  servers?: Record<string, unknown>;
  health?(server: { name: string }): { offFor?: string[]; keyOff?: true };
}

// A specialist may have broader standing access than the CEO who sent this task.
// Look only at this active handoff chain. Existing owner-configured access stays put.
export function ceoAssignment(sender: BotRecord, threadId: string,
  parentOf: (thread: string) => { threadId: string; botId?: string } | undefined,
  lookup: (id: string) => BotRecord | undefined | null) {
  if (isDefaultCeo(sender)) return true;
  const seen = new Set<string>();
  for (let thread = threadId; !seen.has(thread);) {
    seen.add(thread);
    const parent = parentOf(thread);
    if (!parent) return false;
    if (parent.botId && isDefaultCeo(lookup(parent.botId) ?? undefined)) return true;
    thread = parent.threadId;
  }
  return true;
}

export function importsSkill(request: { action?: unknown; skills?: unknown }) {
  return request.action === "import" || (request.action === "batch" && Array.isArray(request.skills) &&
    request.skills.some(item => item?.action === "import"));
}

// Match the execution path to the owner's choice. A private or imported copy wins
// by name, including when disabled. Skip the catalog lookup on ordinary turns.
export function respectSkillChoices(selected: BundledSkill[], list: () => readonly { name: string }[]) {
  if (!selected.some(s => !s.manifest.requiredCapabilities.length)) return selected;
  const overrides = new Set(list().map(s => s.name));
  return selected.filter(s => s.manifest.requiredCapabilities.length || !overrides.has(s.manifest.id));
}

// Selection is a prerequisite, never a read receipt. Do not return connection details,
// discover private servers, probe a machine or contact the provider to plan a handoff.
function connection(bot: BotRecord, sources: WorkSources, name: string) {
  const { servers } = sources;
  if (!canUseMcpServer(bot.toolScope, name)) return { status: "outside_tool_scope" };
  if (!servers || mcpServerProblemFor(servers, name, bot.id)) return { status: "unavailable" };
  const server = servers[name] as { enabled?: boolean };
  if (server.enabled !== true) return { status: "disabled" };
  const health = sources.health?.({ name });
  if (health?.keyOff || health?.offFor?.includes(bot.id)) return { status: "owner_setup_required" };
  if (bot.mcpServers && !bot.mcpServers.includes(name)) {
    // A team update replaces the list. If we cannot preserve it safely, use the owner's editor.
    const preserve = bot.mcpServers.every(id => !mcpServerNameError(id) &&
      canUseMcpServer(bot.toolScope, id) && !mcpServerProblemFor(servers, id, bot.id));
    return preserve ? { status: "needs_review", proposedSelection: [...bot.mcpServers, name] }
      : { status: "owner_setup_required" };
  }
  return { status: "selected_unverified" };
}

export function teamWork(bot: BotRecord, focus: string, server: string | null, sources: WorkSources) {
  const listed = sources.skills?.(bot);
  const names = new Set(listed?.map(s => s.name));
  const enabled = listed?.filter(s => s.enabled && isSkillName(s.name));
  const live = enabled && rankSkills(enabled, focus).slice(0, 3).map(s => s.name);
  // Only suggest shipped guides with a matching invocation. Do not turn a disabled skill back on.
  const guides = sources.bundled.flatMap(({ manifest: m }) => {
    if (names.has(m.id) || !m.defaultEnabled || m.requiredCapabilities.length) return [];
    const trigger = m.triggerTerms.find(term => focus.toLowerCase().includes(term.toLowerCase()));
    return trigger ? [{ name: m.id, trigger }] : [];
  }).slice(0, 3);
  return {
    botId: bot.id,
    enabledMatches: live ?? null,
    bundledGuides: listed ? guides : [],
    ...(server ? { mcp: { name: server, ...connection(bot, sources, server) } } : {}),
    limits: "Names only. Null matches means skill visibility unavailable. Honor manual choices. Verify on the executing bot. " +
      "No read, grant or change occurred. Obtain owner consent for the exact data scope and validate a read-only sample before relying on it. " +
      "selected_unverified is a preflight snapshot only. A subsequent successful scoped tool call confirms that read only. " +
      "Check the actual call, source, scope, time and result. Never infer continuing permission from a report.",
  };
}
