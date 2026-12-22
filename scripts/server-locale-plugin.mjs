// Modified for StartupBot.
// The app's language packs (src/locales/*.json) hold every screen's words, about 13 MB. The server reads only the lines
// it writes itself, the "server." keys (server/server-lines.ts), so the server's bundles carry only those.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SERVER_KEY_PREFIX = "server.";
const PACK = /[\\/]src[\\/]locales[\\/][a-z0-9-]+\.json$/;

/** The pack with only the server's own keys. */
export function serverLinesOnly(pack) {
  return Object.fromEntries(Object.entries(pack).filter(([key]) => key.startsWith(SERVER_KEY_PREFIX)));
}

export const serverLocalePlugin = {
  name: "server-locale",
  setup(build) {
    // Node reads its server bundle as UTF-8, including the localized text.
    build.initialOptions.charset ??= "utf8";
    build.onLoad({ filter: /[\\/]server[\\/]server-line-packs\.ts$/ }, ({ path }) => {
      const root = join(dirname(path), "..");
      const names = join(root, "shared/app-language-names.json");
      const files = [names];
      const entries = Object.keys(JSON.parse(readFileSync(names, "utf8"))).filter(code => code !== "en").map(code => {
        const file = join(root, "src/locales", code + ".json");
        files.push(file);
        const lines = serverLinesOnly(JSON.parse(readFileSync(file, "utf8")));
        return `${JSON.stringify(code)}: () => (${JSON.stringify(lines)})`;
      });
      return {
        contents: `import {addServerLinePacks} from "./server-lines.ts"; addServerLinePacks({${entries.join(",")}});`,
        loader: "js", watchFiles: files,
      };
    });
    build.onLoad({ filter: PACK }, (args) => ({
      contents: JSON.stringify(serverLinesOnly(JSON.parse(readFileSync(args.path, "utf8")))),
      loader: "json",
    }));
  },
};
