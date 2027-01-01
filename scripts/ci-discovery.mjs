import { execFileSync } from "node:child_process";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const commercialTest = file => /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]s$/.test(file);
const commercialRoot = "apps/ai-pilot/commercial/";
export function commercialLane(relativePath) {
  if (relativePath === "scripts/account-journey.test.mjs") return "control-plane";
  return commercialTest(relativePath) ? "commercial" : "unassigned";
}

const special = {
  "evals/ken-paper/mac-comparison/Adaptive-6M/{test,opportunity.test,continuity.test}.mjs": "ken-paper",
  "evals/ken-paper/mac-comparison/Briefing-6M/brief.test.mjs": "ken-paper",
  "evals/ken-paper/mac-comparison/Recovery-6M/{test,cross.test,freshness.test}.mjs": "ken-paper",
  "cloudflare/billing-live/*.test.mjs": "billing-live",
  "cloudflare/browser-app/*.test.mjs": "browser-app",
  "cloudflare/phone-preview/tunnel.test.mjs": "static",
  "cloudflare/startupbot-accounts/**/*.test.ts": "account-page",
  "cloudflare/composio-broker/src/**/*.test.ts": "broker",
  "cloudflare/control-plane/test/**/*.test.ts": "control-plane",
  "cloudflare/control-plane/inbox/scanner/server.test.mjs": "control-plane",
  "relay/test/*.test.ts": "relay",
  "electron/*.node-test.mjs": "electron",
  "startupbot-site/*.test.mjs": "website",
  "skills/catalog/**/*.test.mjs": "offline",
  "server/bot-workspace-id.node-test.mjs": "offline",
  "deploy/e2e/ssh-install-archives.node-test.mjs": "offline",
  "scripts/{ios-simulator-entitlements,opaque-icon,package-payload}.node-test.mjs": "package-linux",
  "server/host/team-files-{rename,windows}.node-test.mjs": "team-files-windows",
};

export function inventory(files, vitest) {
  const rows = {};
  for (const file of files) {
    if (!/(?:^|[./_-])(?:spec|test|node-test)(?:[./_-]|$)/i.test(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    if (!/(?:^|\/)(?:test|spec)[.-]|\.(?:test|spec|node-test)\./i.test(file)) continue;
    if (["cloudflare/composio-broker/src/test-harness.ts", "server/testing/test-tls.ts"].includes(file)) continue;
    if (vitest.has(file)) rows[file] = "vitest";
    else if (file.startsWith(commercialRoot)) rows[file] = commercialLane(file.slice(commercialRoot.length));
    else rows[file] = Object.entries(special).find(([glob]) => posix.matchesGlob(file, glob))?.[1] ?? "unassigned";
  }
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 8e6 }).split("\0");
  const discovered = execFileSync("pnpm", ["exec", "vitest", "list", "--filesOnly"], { encoding: "utf8" });
  const tests = new Set(discovered.trim().split(/\r?\n/));
  const rows = inventory(files, tests);
  const missing = Object.keys(rows).filter(file => rows[file] === "unassigned");
  if (!tests.has("scripts/testing/commercial-ai.test.mjs")) missing.push("commercial wrapper");
  if (!tests.has("scripts/testing/billing-live.test.mjs")) missing.push("billing live wrapper");
  if (!tests.has("scripts/testing/browser-app.test.mjs")) missing.push("browser app wrapper");
  if (!tests.has("scripts/testing/ken-paper.test.mjs")) missing.push("Ken paper wrapper");
  if (missing.length) throw new Error("Assign tests to a CI lane before merging:\n" + missing.join("\n"));
  console.log(JSON.stringify(rows, null, 2));
}
