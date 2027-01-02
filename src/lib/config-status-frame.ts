import type { OnboardingStatus } from "@/lib/onboarding";
import type { ConfigStatus } from "@/state/config-status";
import { sameJson } from "@/state/same-json";

// A setting left out here is wiped from state.config whenever a config frame lands.
export type ConfigStatusFrame = Pick<
  ConfigStatus,
  "awakeLimit" | "pausedBots" | "pausedByPerson" | "heldBots" | "xai" | "mistral" | "minimax" | "cerebras" | "groq" | "greenference" | "modelgo" | "meta" | "deepseek" | "xResearch" | "treg" | "postiz" | "anthropic" | "openai" | "openrouter" | "openaiCompat" | "fleet" | "composio" | "box" | "vps" | "rooms" | "mcp" | "threads" | "threadTitles" | "automaticRecovery" | "cacheKeepWarm" | "teammateSkills" | "localVm" | "opencodeGo" | "tts" | "decider" | "helpers" | "imageGen" | "live" | "savedKeys" | "profile" | "everyBotRules" | "language" | "features" | "onboarding" | "browserEngine" | "browserProfiles" | "edition" | "privacy" | "budgets" | "billing" | "managedPolicy" | "cloudHome" | "team" | "workspaceBanner" | "toolGroups"
>;

/** What the server says about the place itself. Its frames carry them as GET /api/config does, one left out meaning
 * unset (planTurns off Starter, routinesUnreadable once the routines read again); a frame with none of them (an older
 * server's) says nothing about them. */
const PLACE_FIELDS = ["computerName", "newBots", "signIn", "membership", "cloudStarter", "waitingForRoom", "planTurns", "decisions", "safetyFloor", "routinesUnreadable", "botLimit"];

function placeFields(frame: object, held: ConfigStatus | null | undefined): Partial<ConfigStatus> {
  const carried = PLACE_FIELDS.some((field) => field in frame);
  const source = (carried ? frame : held ?? {}) as Record<string, unknown>;
  return Object.fromEntries(PLACE_FIELDS.flatMap((field) => source[field] === undefined ? [] : [[field, source[field]]]));
}

/** `held`: the config the store holds now, which keeps the place fields a frame without them says nothing about. */
export function configStatusFromFrame(frame: ConfigStatusFrame, held?: ConfigStatus | null): ConfigStatus {
  const previous = held && sameWorkspace(held, frame) ? held : undefined;
  return {
    ...placeFields(frame, previous),
    xai: frame.xai,
    mistral: frame.mistral, minimax: frame.minimax,
    cerebras: frame.cerebras,
    groq: frame.groq, greenference: frame.greenference, modelgo: frame.modelgo, deepseek: frame.deepseek,
    meta: frame.meta, xResearch: frame.xResearch, treg: frame.treg, postiz: frame.postiz,
    anthropic: frame.anthropic,
    openai: frame.openai,
    openrouter: frame.openrouter,
    openaiCompat: frame.openaiCompat,
    fleet: frame.fleet, toolGroups: frame.toolGroups,
    composio: frame.composio,
    box: frame.box,
    vps: frame.vps,
    rooms: frame.rooms ?? previous?.rooms,
    privacy: frame.privacy ?? previous?.privacy,
    mcp: frame.mcp,
    threads: frame.threads,
    threadTitles: frame.threadTitles ?? previous?.threadTitles,
    automaticRecovery: frame.automaticRecovery,
    cacheKeepWarm: frame.cacheKeepWarm,
    teammateSkills: frame.teammateSkills,
    localVm: frame.localVm,
    opencodeGo: frame.opencodeGo,
    tts: frame.tts,
    decider: frame.decider, helpers: frame.helpers,
    imageGen: frame.imageGen,
    live: frame.live, savedKeys: frame.savedKeys,
    profile: frame.profile, everyBotRules: frame.everyBotRules,
    language: frame.language,
    features: frame.features,
    onboarding: frame.onboarding,
    browserEngine: frame.browserEngine,
    browserProfiles: frame.browserProfiles,
    edition: frame.edition,
    budgets: frame.budgets,
    billing: frame.billing,
    managedPolicy: frame.managedPolicy,
    ...(frame.pausedByPerson ? { pausedByPerson: frame.pausedByPerson } : {}), ...(frame.heldBots ? { heldBots: frame.heldBots } : {}),
    ...(frame.cloudHome ? { cloudHome: true } : {}), ...(frame.team ? { team: frame.team } : {}), ...(frame.awakeLimit !== undefined ? { awakeLimit: frame.awakeLimit } : {}), ...(frame.pausedBots ? { pausedBots: frame.pausedBots } : {}), ...(frame.workspaceBanner ? { workspaceBanner: frame.workspaceBanner } : {}),
  };
}

export function withEarlyHints(record: OnboardingStatus | undefined, early: readonly string[]): OnboardingStatus | undefined {
  if (!record || early.every((id) => record.hintsSeen.includes(id))) return record;
  return { ...record, hintsSeen: [...new Set([...record.hintsSeen, ...early])] };
}

export function confirmWelcomeHints<T extends { config: ConfigStatus | null }>(state: T, ids: readonly string[]): T {
  const config = state.config;
  if (!config?.onboarding) return state;
  const onboarding = withEarlyHints(config.onboarding, ids);
  return onboarding === config.onboarding ? state : { ...state, config: { ...config, onboarding } };
}

export function dropsConfig(held: ConfigStatus | null, next: ConfigStatus): boolean {
  return held !== null && Object.keys(next).length === 0 && Object.keys(held).length > 0;
}

export type ConfigStatusUpdate =
  | { type: "configStatus"; config: ConfigStatus }
  | { type: "roomTurnTimeoutSaved"; since: number; minutes: number };

function sameWorkspace(a: ConfigStatus, b: Pick<ConfigStatus, "team" | "cloudHome">) {
  return a.team?.id === b.team?.id && !!a.cloudHome === !!b.cloudHome;
}

export function applyConfigStatus<T extends { config: ConfigStatus | null; roomTimeoutRevision?: number }>(
  state: T, action: ConfigStatusUpdate,
): T {
  const held = state.config;
  const revision = state.roomTimeoutRevision ?? 0;
  if (action.type === "roomTurnTimeoutSaved") {
    if (!held || revision !== action.since || held.rooms?.turnTimeoutMinutes === action.minutes) return state;
    const rooms = { ...held.rooms, turnTimeoutMinutes: action.minutes };
    return { ...state, config: { ...held, rooms }, roomTimeoutRevision: revision + 1 };
  }
  const next = action.config;
  if (dropsConfig(held, next) || sameJson(held, next)) return state;
  const changed = !held || !sameWorkspace(held, next) || held.rooms?.turnTimeoutMinutes !== next.rooms?.turnTimeoutMinutes;
  return { ...state, config: next, ...(changed && { roomTimeoutRevision: revision + 1 }) };
}
