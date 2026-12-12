import { join } from "node:path";
import { installedExecSource } from "./installed-server-release.ts";
/** Runnable from a POSIX shell or PowerShell, including cache paths with spaces. */
export function quoteCliArgument(value: string): string {
  const quoted = process.platform === "win32" ? value.replaceAll("'", "''") : value.replaceAll("'", "'\\''");
  return `'${quoted}'`;
}

/** Runnable from a POSIX shell or PowerShell, including cache paths with spaces. */
export function localCliPrefix(script: string): string {
  return `node ${quoteCliArgument(script)}`;
}

/** Format a command for the active checkout, installed package or container. */
export function cliPrefix(env: NodeJS.ProcessEnv = process.env, script = process.argv[1] ?? ""): string {
  const fixed = env.OMB_CLI_PREFIX?.trim();
  if (fixed && fixed !== "npx openmausbot" && fixed !== "npx startupbot") return fixed;
  if (env.npm_lifecycle_event === "startupbot" || env.npm_lifecycle_event === "omb") return "pnpm startupbot";
  // npm 7+ runs an `npx` package from its cache's `_npx` folder (npm_command=exec alone also marks `npx vitest`).
  if (fixed === "npx openmausbot" || fixed === "npx startupbot" || /[\\/]_npx[\\/]/.test(script)) {
    const release = installedExecSource(script);
    if (release) return release.published ? `npx --package=${release.archiveUrl} ${release.packageName}` : localCliPrefix(join(release.packageRoot, "cli.js"));
  }
  return "startupbot";
}

/** `startupbot <rest>` the way this CLI was started. */
export function cliCommand(rest: string, env?: NodeJS.ProcessEnv, script?: string): string {
  return `${cliPrefix(env, script)} ${rest}`;
}

/** Keep CLI examples in user-facing refusal/help hints aligned with the command that launched this process. */
export function formatCliHint(hint: string): string {
  return hint.replaceAll("openmausbot", cliPrefix());
}
