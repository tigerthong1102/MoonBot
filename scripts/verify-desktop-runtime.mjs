import { extractFile } from "@electron/asar";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function verifyDesktopRuntime(archive, sourceRoot) {
  for (const module of [
    "shared/provider-terminal.mjs", "shared/service-hosts.mjs", "shared/startupbot-release.mjs",
    "electron/mobile-account-chat-window.mjs", "electron/native-mobile-account.mjs",
    "electron/mobile-chat/index.html", "electron/mobile-chat/account.css",
    "electron/mobile-chat/account.js", "electron/mobile-chat/preload.cjs",
    "cloudflare/control-plane/inbox/skin-css.mjs", "src/styles.css",
    "src/locales/en.json", "src/locales/vi.json",
    "electron/opc.html", "electron/opc.css", "electron/opc-preload.cjs", "electron/opc-renderer.js",
    "electron/opc-window.mjs", "dist-electron/opc-store.mjs",
    ...["ui","today","roles","plan","cash","copy"].map(name => "apps/ai-pilot/opc-" + name + ".js"),
  ]) {
    if (!extractFile(archive, module).equals(readFileSync(join(sourceRoot, module)))) {
      throw new Error(`Packaged runtime module differs from source: ${module}`);
    }
  }
}
