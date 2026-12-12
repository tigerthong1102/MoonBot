import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { assertPrivateAncestors } from "../../provider-runtime/ownership.ts";
import { runtimeTreeDigest } from "../../provider-runtime/tree-integrity.ts";
import { qualifiedEntry, runtimes, trustedSdkPath } from "../../provider-runtime/runtime.ts";
import { basename, dirname } from "node:path";

export const GROK_BUILD_SDK_VERSION = runtimes.grok.version;
export const GROK_BUILD_SETUP = `Set STARTUPBOT_GROK_BUILD_SDK_DIR to the absolute directory of your own installed @cursor/sdk ${GROK_BUILD_SDK_VERSION} package and restart StartupBot.`;

// Contents of the platform tarballs from the official registry, after verifying their pnpm-lock.yaml SHA-512 pins.
const platformDigests: Record<string, string> = {
  "darwin-arm64": "7626d56bcbed00e96017a8272a13cba4432ef350824965e9f47c60c4f24b4187",
  "darwin-x64": "08b2b03476d7aaf1af04883e64bedc2f5eee363c5e91a0c7e86c7f228eeccb40",
  "linux-arm64": "1c69c9a8161bbca07febdfe3220f3763a2cc17e0350fa3a8fe2629b168d2f39a",
  "linux-x64": "9420727eb89890e5bba6df16eece098abbb5ad89bcc9e5f5864a6f60c2fabae5",
  "win32-x64": "5f41253b462e7c6f696a476f3502f8d4a9be11d5afe035fba7d837203ccfacbe",
};

export function grokBuildSdkEntry(directory: string | undefined): string | undefined {
  const platform = process.platform + "-" + process.arch;
  const digest = platformDigests[platform];
  const entry = digest && qualifiedEntry("grok", directory);
  if (!entry) return;
  try {
    const name = "@cursor/sdk-" + platform;
    const manifest = createRequire(entry).resolve(name + "/package.json");
    if (!trustedSdkPath(manifest) || realpathSync(manifest) !== manifest) return;
    const folder = dirname(manifest);
    assertPrivateAncestors(folder);
    const meta = JSON.parse(readFileSync(manifest, "utf8"));
    if (meta.name !== name || meta.version !== GROK_BUILD_SDK_VERSION || !meta.os?.includes(process.platform) || !meta.cpu?.includes(process.arch)) return;
    return runtimeTreeDigest(folder, true) === digest ? entry : undefined;
  } catch { return; }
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
