export function nvmBinDirs(home: string): string[];
export function terminalLaunch(command: string, platform?: NodeJS.Platform, has?: (program: string) => boolean): { command: string; args: string[] } | null;
