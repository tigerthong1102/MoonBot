import { join } from "node:path";
import { DEFAULT_WELCOME, KEN_WELCOME_LIMIT, KEN_WELCOME_URL, parseWelcome, type WelcomeFeed } from "../../shared/ken-welcome.ts";
import { DATA_DIR } from "../config.ts";
import { RemoteJsonFile, type RemoteFileOptions } from "./remote-file.ts";

export function createWelcomeStore(options: RemoteFileOptions) {
  const env = options.env ?? process.env;
  const enabled = env.OMB_DESKTOP_PARENT === "1" ? env.STARTUPBOT_KEN_WELCOME === "1" && env.OMB_SMOKE_TEST !== "1" && !env.CI
    : env.OMB_DISABLE_ANNOUNCEMENTS !== "1" && env.STARTUPBOT_KEN_WELCOME !== "0";
  return new RemoteJsonFile<WelcomeFeed>({ ...options, env: { OMB_DISABLE_ANNOUNCEMENTS: enabled ? "0" : "1" } }, {
    name: "ken-welcome",
    cachePath: join(options.dataDir, "providers", "announcements", "ken-welcome.json"),
    url: KEN_WELCOME_URL,
    maxBytes: KEN_WELCOME_LIMIT,
    bundled: DEFAULT_WELCOME,
    parse(raw, now) {
      const value = parseWelcome(raw, now);
      return value ? { ok: true, value, skipped: [] } : { ok: false, error: "Invalid welcome text" };
    },
    updatedAt: (feed) => feed.updatedAt,
  });
}

let store: ReturnType<typeof createWelcomeStore> | undefined;

export async function welcomeForPage() {
  const source = store ??= createWelcomeStore({ dataDir: DATA_DIR, timeoutMs: 2_500 });
  if (source.disabled) return DEFAULT_WELCOME;
  await source.ready(850, true);
  return source.current();
}
