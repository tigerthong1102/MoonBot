import { installedServerRelease } from "./installed-server-release.ts";
/** Format a command for the active checkout, installed package or container. */
export function cliPrefix(env: NodeJS.ProcessEnv = process.env, script = process.argv[1] ?? ""): string {
  const fixed = env.OMB_CLI_PREFIX?.trim();
  if (fixed && fixed !== "npx openmausbot" && fixed !== "npx startupbot") return fixed;
  if (env.npm_lifecycle_event === "startupbot" || env.npm_lifecycle_event === "omb") return "pnpm startupbot";
  // npm 7+ runs an `npx` package from its cache's `_npx` folder (npm_command=exec alone also marks `npx vitest`).
  if (fixed === "npx openmausbot" || fixed === "npx startupbot" || /[\\/]_npx[\\/]/.test(script)) {
    const release = installedServerRelease(script);
    if (release) return `npx --package=${release.archiveUrl} ${release.packageName}`;
  }
  return "startupbot";
}

/** `startupbot <rest>` the way this CLI was started. */
export function cliCommand(rest: string, env?: NodeJS.ProcessEnv, script?: string): string {
  return `${cliPrefix(env, script)} ${rest}`;
}
