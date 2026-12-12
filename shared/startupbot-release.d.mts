export const STARTUPBOT_RELEASES: string;
export function startupbotRelease(version: unknown, installedPackage?: "startupbot" | "openmausbot"): { version: string; tagUrl: string; archiveUrl: string } | null;
