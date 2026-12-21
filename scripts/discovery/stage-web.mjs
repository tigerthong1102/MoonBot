import { readFile, writeFile, realpath } from "node:fs/promises";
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
const files = [
  "cloudflare/browser-app/discovery-proxy.mjs",
  "src/components/BrowserWhatsNew.tsx",
  "src/components/UpdateChoices.tsx",
  "src/components/ArticleAlerts.tsx",
  "src/lib/discovery.ts",
  "src/lib/browser-whats-new.ts",
  "shared/discovery-topics.json",
];
const inputs = await Promise.all(files.map((file) => readFile(join(root, file))));
if (!installed) apply([]);
await Promise.all(files.map((file, i) => writeFile(join(dest, file), inputs[i])));
