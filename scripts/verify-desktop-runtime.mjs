import { extractFile } from "@electron/asar";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function verifyDesktopRuntime(archive, sourceRoot) {
  for (const module of ["shared/provider-terminal.mjs", "shared/service-hosts.mjs", "shared/startupbot-release.mjs"]) {
    if (!extractFile(archive, module).equals(readFileSync(join(sourceRoot, module)))) {
      throw new Error(`Packaged runtime module differs from source: ${module}`);
    }
  }
}
