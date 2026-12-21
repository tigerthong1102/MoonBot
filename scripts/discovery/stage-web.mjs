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
const hasQuestions = (await readFile(join(dest, "src/components/Composer.tsx"), "utf8")).includes("whenQuestionAccepted");
const questionHooks = (args) => execFileSync("git", ["apply", ...args, questions], { cwd: dest, stdio: "inherit" });
questionHooks(["--check", ...(hasQuestions ? ["--reverse"] : [])]);
const files = [
  "src/components/TwinSuggestions.tsx",
  "cloudflare/browser-app/discovery-proxy.mjs",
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
];
await mkdir(join(dest, "shared/discovery"), { recursive: true });
const inputs = await Promise.all(files.map((file) => readFile(join(root, file))));
if (!installed) apply([]);
if (!hasEvents) hooks([]);
if (!hasQuestions) questionHooks([]);
await Promise.all(files.map((file, i) => writeFile(join(dest, file), inputs[i])));
