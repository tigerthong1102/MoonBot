export function terminalLaunch(command: string, platform?: NodeJS.Platform, has?: (program: string) => boolean): { command: string; args: string[] } | null;
export function openBlankTerminal(platform?: NodeJS.Platform, run?: typeof import("node:child_process").execFile): Promise<boolean>;
