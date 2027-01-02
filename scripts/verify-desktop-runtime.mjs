import { extractFile } from "@electron/asar";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import registry from "../shared/localization/registry.json" with { type: "json" };

export function verifyDesktopRuntime(archive, sourceRoot) {
  // Electron loads the same two pure modules that the Vite build ships in Resources/ui.
  for (const module of ["zalo-command.mjs", "zalo-mark.mjs"]) {
    const file=readFileSync(join(dirname(archive),"ui","zalo",module));
    if (!file.equals(readFileSync(join(sourceRoot,"shared",module)))) throw Error("Mismatched Zalo UI module: "+module);
  }
  for (const module of [
    "shared/provider-terminal.mjs", "shared/service-hosts.mjs", "shared/startupbot-release.mjs",
    "electron/main.mjs", "electron/ga4.mjs", "electron/desktop-privacy.mjs", "electron/startup-cache-eviction.mjs",
    "electron/mobile-account-chat-window.mjs", "electron/native-mobile-account.mjs",
    "electron/mobile-chat/index.html", "electron/mobile-chat/account.css",
    "electron/mobile-chat/account.js", "electron/mobile-chat/tools.js", "electron/mobile-chat/transcript.js", "electron/mobile-chat/preload.cjs",
    "apps/ai-pilot/usage-view.js", "apps/ai-pilot/mobile-ai-routine-ui.js", "apps/ai-pilot/mobile-reminder-ui.js",
    "apps/ai-pilot/commercial/compact-action.js",
    "cloudflare/control-plane/inbox/skin-css.mjs", "src/styles.css",
    "shared/localization/registry.json",
    ...registry.filter(row => row.shipping).map(row => `src/locales/${row.id}.json`),
    "electron/native-text.cjs", "electron/opc.html", "electron/opc.css", "electron/opc-preload.cjs", "electron/opc-renderer.js",
    "electron/opc-window.mjs", "electron/opc-work-links.mjs", "electron/opc-goal-view.js", "dist-electron/opc-store.mjs", "dist-electron/opc-renderer.js",
    ...["ui","today","roles","plan","cash","copy","objective"].map(name => "apps/ai-pilot/opc-" + name + ".js"),
  ]) {
    // ASAR walks nested directories using the host OS path separator.
    if (!extractFile(archive, normalize(module)).equals(readFileSync(join(sourceRoot, module)))) {
      throw new Error(`Packaged runtime module differs from source: ${module}`);
    }
  }
}
