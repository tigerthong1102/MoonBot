// Modified for StartupBot.
import type { CloudAccountState } from "../../electron/cloud-account.mjs";
import { track } from "@/lib/analytics";
import { teamPeoplePage } from "@/lib/app-links";
import { TEAMS_NOTICE } from "@/lib/notices";
import { whatsNewAudience } from "@/lib/whats-new";
import type { WelcomeViewer } from "@/lib/onboarding";

/** The Team plan's checkout on the Cloud website, tagged for this popup on the Cloud's funnel. */
export const TEAMS_SOURCE = "app_whats_new_teams";

/** What the Teams popup offers this person: on a Team Cloud, its Owner and Admins invite people from the team's People
 * page and its members are only told, as is a desktop whose Cloud sign-in is already in a team; everyone else starts a
 * team, in the app's own Add a Cloud when they have a Cloud plan of their own on this desktop (the website's Get Team
 * only tells them to write in), else on the website. */
export type TeamsAction =
  | { kind: "invite"; url: string }
  | { kind: "got-it"; withoutTeam?: true }
  | { kind: "start"; inApp: true };

export function teamsAction({ team, viewer, account, canAddCloud }: {
  team: { id: string; cloudPage?: string } | null | undefined;
  viewer: Pick<WelcomeViewer, "canSave" | "teamRole"> | null;
  /** This desktop's MausBot Cloud sign-in, on its own page; null elsewhere. */
  account: CloudAccountState | null;
  /** The app's Add a Cloud can open here. */
  canAddCloud: boolean;
}): TeamsAction {
  if (team) {
    const admin = viewer?.teamRole === "owner" || viewer?.teamRole === "admin" || (viewer?.teamRole === undefined && viewer?.canSave === true);
    const url = admin ? teamPeoplePage(team, "invite") : null;
    return url ? { kind: "invite", url } : { kind: "got-it" };
  }
  const audience = account === null ? null : whatsNewAudience(account);
  return canAddCloud && audience === "own" ? { kind: "start", inApp: true } : audience === "team" ? { kind: "got-it" } : { kind: "got-it", withoutTeam: true };
}

/** The account menu's Create a team, for someone with no team: what What's new's Team slide starts (Add a Cloud in the app
 * for a plan of one's own, else the website's Team checkout), wherever that slide may show. Null where it may not. */
export function createTeamAction({ team, account, canAddCloud, branded, organization, promotions, remote }: {
  team: boolean;
  account: CloudAccountState | null;
  canAddCloud: boolean;
  branded: boolean;
  /** An organization runs this desktop; null while that is read. */
  organization: boolean | null;
  promotions: boolean;
  remote: boolean;
}): { inApp: true } | null {
  if (team || branded || organization !== false || !promotions || remote) return null;
  const action = teamsAction({ team: null, viewer: null, account, canAddCloud });
  if (action.kind !== "start") return null;
  return { inApp: true };
}

export type TeamsStep = "seen" | "invite" | "start_team" | "see_team_plans" | "got_it" | "not_now" | "close";
type TeamsAudience = "team_admin" | "team_member" | "no_team";

export function teamsAudience(action: TeamsAction): TeamsAudience {
  return action.kind === "invite" ? "team_admin" : action.kind === "got-it" && !action.withoutTeam ? "team_member" : "no_team";
}

/** The `whats_new` event, as the earlier popup counts its steps, under this popup's campaign. */
export function reportTeams(action: TeamsStep, shown: TeamsAction) {
  track("whats_new", { action, slide: "teams", audience: teamsAudience(shown), campaign: TEAMS_NOTICE });
}
