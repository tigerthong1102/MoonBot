// Modified for StartupBot.
export interface HelperFollowupFacts {
  /** "own": an AI of the person's own answers; "backup": only the free backup model works; "none": no AI yet. */
  ai: "own" | "backup" | "none";
  /** The apps every bot here can use, by name. */
  apps: string[];
  /** The person's other bots, and the routines running here, when it looked. */
  bots: number;
  routines: number;
  /** On a team, for someone who can't connect an AI: the name of the person who does; empty until the team's owner has
   * opened the team. */
  connects?: string;
}

export interface HelperFollowupField {
  helperFollowup?: HelperFollowupFacts;
}

export const FOLLOWUP_ENGLISH = {
  "helperIntro.followup.noAi": "Connect your AI account or a local model so I can reply.",
  "helperIntro.followup.backup": "I’m using a free backup model. You can connect another AI in Settings.",
  "helperIntro.followup.noAiOwner": "Before I can do real work, I need an AI to think with. {name} connects that for the team, and I'll take it from there.",
  "helperIntro.followup.noAiTeamOwner": "Before I can do real work, I need an AI to think with. The team's owner connects that, and I'll take it from there.",
  "helperIntro.followup.backupOwner": "For now I'm thinking with a free backup model. {name} can connect a better one for the team.",
  "helperIntro.followup.backupTeamOwner": "For now I'm thinking with a free backup model. The team's owner can connect a better one.",
} as const;

export type FollowupKey = keyof typeof FOLLOWUP_ENGLISH;
type Say = (key: FollowupKey, params?: Record<string, string | number>) => string;

export function followupText({ ai, connects }: Pick<HelperFollowupFacts, "ai" | "connects">, say: Say): string | undefined {
  if (ai === "own") return;
  const none = ai === "none";
  if (connects === undefined) return say(none ? "helperIntro.followup.noAi" : "helperIntro.followup.backup");
  if (connects) return say(none ? "helperIntro.followup.noAiOwner" : "helperIntro.followup.backupOwner", { name: connects });
  return say(none ? "helperIntro.followup.noAiTeamOwner" : "helperIntro.followup.backupTeamOwner");
}

/** The English the server stores, which the model reads. */
export function englishFollowup(facts: HelperFollowupFacts): string | undefined {
  const fill = (key: FollowupKey, params?: Record<string, string | number>) =>
    FOLLOWUP_ENGLISH[key].replace(/\{(\w+)\}/g, (match, name: string) => (params && name in params ? String(params[name]) : match));
  return followupText(facts, fill);
}
