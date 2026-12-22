import { mkdir, readFile, writeFile, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dest = await realpath(process.argv[2] || "");
if (!process.argv[2] || dest === (await realpath(root))) throw Error("Use a separate copy of the browser build");
const patch = join(root, "scripts/discovery/web.patch");
const apply = (args) => execFileSync("git", ["apply", ...args, patch], { cwd: dest, stdio: "inherit" });
const marker = await readFile(join(dest, "cloudflare/browser-app/auth.mjs"), "utf8");
const installed = marker.includes("return proxyDiscovery(");
apply(["--check", ...(installed ? ["--reverse"] : [])]);
const events = join(root, "scripts/discovery/events.patch");
const hasEvents = (await readFile(join(dest, "src/state/store.tsx"), "utf8")).includes("@/lib/update-events");
const hooks = (args) => execFileSync("git", ["apply", ...args, events], { cwd: dest, stdio: "inherit" });
hooks(["--check", ...(hasEvents ? ["--reverse"] : [])]);
const questions = join(root, "scripts/discovery/questions.patch");
const hasQuestions = (await readFile(join(dest, "src/components/Composer.tsx"), "utf8")).includes(
  "whenQuestionAccepted",
);
const questionHooks = (args) => execFileSync("git", ["apply", ...args, questions], { cwd: dest, stdio: "inherit" });
questionHooks(["--check", ...(hasQuestions ? ["--reverse"] : [])]);
const privacy = join(root, "scripts/discovery/privacy.patch");
const hasPrivacy = (await readFile(join(dest, "src/lib/usage-data.ts"), "utf8")).includes(
  "export const accountActivityAllowed",
);
const privacyHook = (args) => execFileSync("git", ["apply", ...args, privacy], { cwd: dest, stdio: "inherit" });
privacyHook(["--check", ...(hasPrivacy ? ["--reverse"] : [])]);
const feed = join(root, "scripts/discovery/public-feed.patch");
const hasFeed = (await readFile(join(dest, "src/lib/relay-server.ts"), "utf8")).includes(
  'input.startsWith("/api/web/whats-new?")',
);
const feedHook = (args) => execFileSync("git", ["apply", ...args, feed], { cwd: dest, stdio: "inherit" });
feedHook(["--check", ...(hasFeed ? ["--reverse"] : [])]);
const files = [
  "src/components/TwinSuggestions.tsx",
  "cloudflare/browser-app/discovery-proxy.mjs",
  "cloudflare/browser-app/whats-new.mjs",
  "src/components/BrowserWhatsNew.tsx",
  "src/components/UpdateChoices.tsx",
  "src/components/ArticleAlerts.tsx",
  "src/components/UpdatePrivacy.tsx",
  "src/components/UpdateFeedback.tsx",
  "src/lib/update-events.ts",
  "src/lib/question-hints.ts",
  "shared/discovery/prompts.json",
  "shared/discovery/exclude.json",
  "src/lib/discovery.ts",
  "src/lib/browser-whats-new.ts",
  "shared/discovery-topics.json",
  "shared/browser-whats-new.json",
  "shared/browser-edition.mjs",
  "shared/browser-edition.d.mts",
];
await mkdir(join(dest, "shared/discovery"), { recursive: true });
const inputs = await Promise.all(files.map((file) => readFile(join(root, file))));
// This browser checkout has its own translations. Carry only this feature's
// keys and the corresponding English source hashes into the staged build.
const filename = (base, lang) => join(base, "src/locales", lang + ".json");
async function readPack(base, lang) {
  return JSON.parse(await readFile(filename(base, lang), "utf8"));
}
const updates = (pack) =>
  Object.fromEntries(Object.entries(pack).filter(([key]) => key.startsWith("personalUpdates.")));
const hashes = await readPack(root, "source-hashes");
const stagedHashes = await readPack(dest, "source-hashes");
const catalogs = await Promise.all(
  ["en", ...Object.keys(hashes.locales)].map(async (lang) => {
    const strings = updates(await readPack(root, lang));
    const existing = await readPack(dest, lang);
    if (lang !== "en") {
      if (!stagedHashes.locales[lang]) throw Error("Missing browser locale: " + lang);
      Object.assign(stagedHashes.locales[lang], updates(hashes.locales[lang]));
    }
    return [lang, { ...existing, ...strings }];
  }),
);
catalogs.push(["source-hashes", stagedHashes]);
if (!installed) apply([]);
if (!hasEvents) hooks([]);
if (!hasQuestions) questionHooks([]);
if (!hasPrivacy) privacyHook([]);
if (!hasFeed) feedHook([]);
await Promise.all(files.map((file, i) => writeFile(join(dest, file), inputs[i])));
await Promise.all(
  catalogs.map(([lang, pack]) => writeFile(filename(dest, lang), JSON.stringify(pack, null, 2) + "\n")),
);
