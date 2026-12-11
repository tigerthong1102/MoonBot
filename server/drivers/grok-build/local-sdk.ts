import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

export const GROK_BUILD_SDK_VERSION = "1.5.3";
export const GROK_BUILD_SETUP = `Set STARTUPBOT_GROK_BUILD_SDK_DIR to the absolute directory of your own installed @cursor/sdk ${GROK_BUILD_SDK_VERSION} package and restart StartupBot.`;

export function grokBuildSdkEntry(directory: string | undefined): string | undefined {
  if (!directory || !isAbsolute(directory)) return undefined;
  try {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    if (manifest.name !== "@cursor/sdk" || manifest.version !== GROK_BUILD_SDK_VERSION) return undefined;
    const entry = join(directory, "dist", "cjs", "index.js");
    return statSync(entry).isFile() ? entry : undefined;
  } catch {
    return undefined;
  }
}

/** A boxed bridge needs the operator's dedicated installation and its platform dependencies. */
export function grokBuildSdkMounts(directory: string | undefined): string[] {
  if (!directory || !grokBuildSdkEntry(directory)) return [];
  const scope = dirname(directory);
  const modules = dirname(scope);
  return basename(modules) === "node_modules" && basename(scope) === "@cursor" && basename(directory) === "sdk"
    ? [modules]
    : [directory];
}
