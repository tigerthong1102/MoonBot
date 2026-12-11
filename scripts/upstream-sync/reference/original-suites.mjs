// Run the exact vendor test sources against both isolated application trees.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const originalSuites = [
  "server/drivers/acp/custom-model-catalog.test.ts",
  "server/drivers/acp/session-model-controls.test.ts",
  "server/drivers/acp/retry-cancellation.test.ts",
  "server/drivers/chat-tool-approval.test.ts",
  "server/mcp-app-cancellation.test.ts",
  "server/request-auth.test.ts",
  "server/routine-interval-gap.test.ts",
  "server/saved-steps/dispatch.test.ts",
  "server/saved-steps/journal.test.ts",
  "server/saved-steps/replay.test.ts",
  "server/thread-archive.test.ts",
  "server/routes/notifications.test.ts",
  "src/components/model-picker-reasoning.test.ts",
  "src/components/skills-finder/finder-model.test.ts",
  "src/lib/phone-pairing.test.ts",
  "src/lib/companion-pairing.test.ts",
  "src/lib/skill-import.test.ts",
  "src/lib/websocket-events.test.ts",
];

const recoverySuites = [
  "server/atomic.test.ts",
  "server/compaction-summary.test.ts",
  "server/host/conversation-compaction.test.ts",
  "server/headless/events-reconnect.test.ts",
  "server/team-memory-search-cost.test.ts",
  "server/data/sheet.test.ts",
  "src/components/file-viewers/pdf-viewer.dom.test.ts",
  "src/lib/pdf-view.test.ts",
  "src/lib/sheet-cells.test.ts",
  "src/state/data-sheets.test.ts",
  "src/components/bot-settings/skill-import.dom.test.ts",
];

const engineSuites = [
  "server/drivers/acp/grok-session.test.ts",
  "server/drivers/acp/session-modes.test.ts",
  "server/drivers/acp/session-reports.test.ts",
  "server/drivers/chat-parallel-tools.test.ts",
  "server/drivers/claude-context-usage.test.ts",
  "server/drivers/openai-chat-local-model.test.ts",
  "server/drivers/pi-session-recovery.test.ts",
  "server/drivers/pi-session-spawn.test.ts",
  "server/drivers/mcp-lazy-catalog.test.ts",
  "server/host/routine-script-host.test.ts",
  "server/host/routine-script-tools.test.ts",
  "server/webhook-idempotency.test.ts",
  "server/webhook-payload-filter.test.ts",
];

const navigationSuites = [
  "src/components/Sidebar.simple-mode.test.ts",
  "src/components/Sidebar.conversation-preview.dom.test.ts",
  "src/components/SidebarFooterNav.test.ts",
  "src/components/FilePreviewContent.outside.dom.test.ts",
  "src/components/MarkdownFilePreview.dom.test.ts",
  "src/components/PhoneDevicesSection.consent.dom.test.ts",
  "src/components/ServerPairingCard.computer.dom.test.ts",
  "src/components/devices/PairCodePanel.relay.dom.test.ts",
  "src/components/SkillsSection.rename.dom.test.ts",
  "src/components/TeammateSkillsSettings.dom.test.ts",
  "src/components/HandoffPreview.dom.test.ts",
  "src/hooks/use-phone-back.dom.test.ts",
];

const groups = {
  "--original-suites": originalSuites,
  "--recovery-suites": recoverySuites,
  "--engine-suites": engineSuites,
  "--navigation-suites": navigationSuites,
};

export function compareOriginalSuites({ roots, workspace, report, destination, group }) {
  const suites = groups[group];
  const results = {};
  const fixtures = {};
  const productFixtures = {};
  for (const name of suites) {
    const bytes = readFileSync(join(roots.reference, name));
    productFixtures[name] = readFileSync(join(roots.candidate, name));
    fixtures[name] = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(join(roots.candidate, name), bytes);
  }
  let complete = true;
  for (const [side, root] of Object.entries({ ...roots, candidateOwnTests: roots.candidate })) {
    if (side === "candidateOwnTests") {
      for (const [name, bytes] of Object.entries(productFixtures)) writeFileSync(join(root, name), bytes);
    }
    const home = join(workspace, side + "-home");
    mkdirSync(home);
    const output = join(home, "results.json");
    const proc = spawnSync(process.execPath, [
      resolve("node_modules/vitest/vitest.mjs"), "run", "--maxWorkers=2", "--reporter=json",
      "--outputFile", output, ...suites,
    ], {
      cwd: root, timeout: 300000, encoding: "utf8",
      env: { PATH: dirname(process.execPath) + ":/usr/bin:/bin", HOME: home, USERPROFILE: home,
        OMB_DATA_DIR: join(home, "data"), TMPDIR: home, XDG_CONFIG_HOME: home, CI: "false" },
    });
    if (proc.error) throw proc.error;
    const data = JSON.parse(readFileSync(output));
    const cases = {};
    for (const file of data.testResults) {
      const name = relative(realpathSync(root), realpathSync(file.name));
      cases[name] = { status: file.status, message: file.message, assertions: file.assertionResults.map(a => ({
        name: a.fullName, status: a.status, ...(a.status === "failed" && { errors: a.failureMessages }),
      })) };
    }
    results[side] = { exit: proc.status, passed: data.numPassedTests, failed: data.numFailedTests, cases };
    complete &&= suites.every(name => cases[name]?.assertions.length && cases[name].assertions.every(a => ["passed", "failed"].includes(a.status)));
  }
  const signature = cases => Object.entries(cases).flatMap(([suite, entry]) =>
    entry.assertions.map(a => JSON.stringify([suite, a.name, a.status]))).sort();
  const equivalent = JSON.stringify(signature(results.reference.cases)) === JSON.stringify(signature(results.candidate.cases));
  const actualDifferences = [];
  for (const suite of suites) {
    const original = results.reference.cases[suite]?.assertions ?? [];
    const product = results.candidate.cases[suite]?.assertions ?? [];
    const status = list => new Map(list.map(a => [a.name, a.status]));
    const left = status(original), right = status(product);
    for (const name of new Set([...left.keys(), ...right.keys()])) {
      if (left.get(name) !== right.get(name)) actualDifferences.push({ suite, name, reference: left.get(name), candidate: right.get(name) });
    }
  }
  const { reference, candidate, host, versions, referenceAdapter } = report;
  writeFileSync(destination, JSON.stringify({ reference, candidate, host, versions, referenceAdapter,
    conditions: "Original filtered vendor test files executed verbatim in both trees. Fresh application data and homes, same candidate dependency installation.", fixtures, results, equivalent, actualDifferences }, null, 2) + "\n");
  if (!complete || !equivalent || Object.values(results).some(side => side.exit !== 0)) process.exitCode = 1;
}
