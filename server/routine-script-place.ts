// Modified for StartupBot.
// A Team Cloud cannot run routine scripts with a member's identity. Executing them as the team would grant
// access to another principal's apps and browser.
let refused: string | null = null;

export const TEAM_CLOUD_SCRIPTS = "Routine scripts don't run on a Team Cloud yet. Remove the script, and the routine runs the AI on each tick.";

export function setScriptsRefused(text: string | null): void {
  refused = text;
}

/** Why scripts don't run here, or null when they do. */
export const scriptsRefused = (): string | null => refused;
