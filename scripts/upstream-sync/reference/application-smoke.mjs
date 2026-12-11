// Run from the product checkout: node scripts/upstream-sync/reference/application-smoke.mjs <candidate> <report.json> [--phases|--immediate|--cpu] [reference]
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { basename, join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [candidate, destination] = process.argv.slice(2);
assert(candidate && destination, "Supply candidate commit and report path");
const filteredVendor = "52116a9baf08ea860f2a21fe0293842a27e608f8";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const upstream = process.argv[5] ? git("rev-parse", "--verify", process.argv[5] + "^{commit}") : filteredVendor;
const workspace = mkdtempSync(join(os.tmpdir(), "reference-chat-"));
const specs = ["block-actions", "streaming", "stream-fade", "stream-identity"].map(name => "src/components/ChatMarkdown." + name + ".test.ts");
specs.push("src/components/ThreadCleanupSettings.dom.test.ts", "src/components/PinnedPanelsSettings.dom.test.ts");
const sum = data => createHash("sha256").update(data).digest("hex");
const round = value => Math.round(value * 10) / 10;
const report = {
  reference: upstream, candidate: git("rev-parse", "--verify", candidate + "^{commit}"),
  host: { os: os.type(), release: os.release(), arch: os.arch(), cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, ramGiB: round(os.totalmem() / 2 ** 30), node: process.version, loadStart: os.loadavg() },
  startedAt: new Date().toISOString(),
  compileCache: Boolean(process.env.NODE_COMPILE_CACHE),
  conditions: "Three paired trials, alternating which side runs first. Six fresh temporary server homes. Same installed candidate dependencies for both sides. Source server, loopback HTTP, real app store and driver with repository fake Claude executable. Warm filesystem possible, uncontrolled shared host load. Startup includes readiness polling and starter profile initialization. Chat polling every 25 ms. Real React components in happy-dom with mocked clipboard, settings API and UI mode. No model, paid account, production bundle, browser painting or physical device in this workload.",
  versions: Object.fromEntries(["vitest", "react", "happy-dom"].map(p => [p, JSON.parse(readFileSync("node_modules/" + p + "/package.json")).version])),
  samples: [], ui: {},
};
const roots = {};
try {
  for (const side of ["reference", "candidate"]) {
    const root = roots[side] = join(workspace, side);
    mkdirSync(root);
    const archive = join(workspace, side + ".tar");
    git("archive", "-o", archive, report[side]);
    execFileSync("tar", ["-xf", archive, "-C", root]); rmSync(archive);
    const modules = join(root, "node_modules");
    if (["--navigation-suites", "--recovery-suites", "--build-renderers"].includes(process.argv[4])) {
      // The PDF worker is served as a Vite asset. It must reside inside the
      // fixture's source root, just as it does in an installed checkout.
      mkdirSync(modules);
      for (const name of readdirSync("node_modules")) {
        const source = resolve("node_modules", name);
        if (name === "pdfjs-dist") cpSync(realpathSync(source), join(modules, name), { recursive: true });
        else symlinkSync(source, join(modules, name));
      }
    } else symlinkSync(resolve("node_modules"), modules, "dir");
    if (side === "reference" && upstream === filteredVendor) {
      const stub = `import { z } from "zod";
export const MASCOT_BODY_IDS = ["fixture-circle"] as const;
export const DEFAULT_MASCOT_BODY = MASCOT_BODY_IDS[0];
export const mascotBodySchema = z.enum(MASCOT_BODY_IDS);
export const botMascotBody = () => DEFAULT_MASCOT_BODY;
const outline = '<circle cx="110" cy="110" r="85"/>';
const circle = { id: DEFAULT_MASCOT_BODY, name: "Fixture circle", fit: "scale(1)",
  body: '<circle cx="110" cy="110" r="85" fill="{{GRADIENT}}"/>',
  clip: outline, anchor: { x: 110, y: 110, scale: 1 } };
export const MASCOT_BODIES = { cursor: circle, "fixture-circle": circle };
`;
      writeFileSync(join(root, "packages/phone-protocol/src/mascot-bodies.ts"), stub, { flag: "wx" });
      const faceStub = `export const FACE_BOX = 220, FACE_CENTRE = [110, 110], EXPRESSION_COUNT = 1;
export const GAZE_TRAVEL = { x: 1, y: 1 }, MOUTH_STROKE = 2;
const square = (x, y) => [[x-3,y-3], [x+3,y-3], [x+3,y+3], [x-3,y+3]];
export const EXPRESSIONS = [[square(90, 100), square(130, 100)]];
export const GAZE = [[0, 0]], MOUTHS = [[8, 0]];
export function mouthFrame() { return { x: 110, y: 124, angle: 0 }; }
`;
      writeFileSync(join(root, "packages/phone-protocol/src/cursor-face-data.ts"), faceStub, { flag: "wx" });
      report.referenceAdapter = { purpose: "Independently defined circle, square eyes and one neutral mouth provide the rendering inputs required by the reference UI. The workload qualifies navigation and interaction, with no comparison of the excluded artwork or its expressions.", bodySha256: sum(stub), faceSha256: sum(faceStub) };
    }
  }
  if (process.argv[4] === "--build-renderers") {
    const { buildRenderers } = await import("./renderer-latency-build.mjs");
    buildRenderers({ roots, report, destination, filteredVendor });
  } else if (process.argv[4] === "--attachments") {
    const { measureAttachments } = await import("./attachment-stream.mjs");
    await measureAttachments({ roots, report, destination });
  } else if (process.argv[4] === "--resources") {
    const { measureResources } = await import("./application-resources.mjs");
    await measureResources({ roots, report, destination });
  } else if (["--original-suites", "--recovery-suites", "--engine-suites", "--navigation-suites"].includes(process.argv[4])) {
    const { compareOriginalSuites } = await import("./original-suites.mjs");
    compareOriginalSuites({ roots, workspace, report, destination, group: process.argv[4] });
  } else if (["--phases", "--immediate", "--cpu"].includes(process.argv[4])) {
    const { measurePhases } = await import("./application-phases.mjs");
    await measurePhases({ roots, workspace, report, destination });
  } else {
    for (const [side, root] of Object.entries(roots)) {
      const home = join(workspace, side + "-home");
      mkdirSync(home);
      const result = join(home, "vitest.json");
      const run = spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", ...specs, "--reporter=json", "--outputFile", result], {
        cwd: root, env: { PATH: dirname(process.execPath), HOME: home, TMPDIR: workspace, XDG_CONFIG_HOME: home, CI: "false" }, timeout: 180000,
      });
      if (run.error) throw run.error;
      const data = JSON.parse(readFileSync(result));
      for (const entry of data.testResults.filter(t => t.status === "failed")) console.error(entry.message, entry.assertionResults.filter(a => a.status === "failed").map(a => a.failureMessages));
      assert(run.status === 0 && data.success && data.numPassedTests > 0);
      report.ui[side] = data.testResults.map(row => ({
        suite: basename(row.name),
        sha256: sum(readFileSync(row.name)),
        passed: row.assertionResults.map(a => {
          assert.equal(a.status, "passed");
          return a.title;
        }),
      })).sort((a, b) => a.suite.localeCompare(b.suite));
    }
    assert.deepEqual(report.ui.candidate, report.ui.reference, "The UI comparison must run identical fixtures");
    for (const side of ["reference", "candidate", "candidate", "reference", "reference", "candidate"]) {
      const root = roots[side];
      const { launchVerificationServer } = await import(pathToFileURL(join(root, "scripts/control-omb.ts")));
      const start = performance.now();
      const server = await launchVerificationServer({});
      try {
        const url = server.info.url;
        assert.equal(new URL(url).hostname, "127.0.0.1");
        const request = (path, body) => fetch(url + path, {
          method: body ? "POST" : "GET",
          headers: { origin: url, "content-type": "application/json" },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(10000),
        });
        const ready = performance.now();
        const created = await request("/api/bots", { modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
        assert.equal(created.status, 201);
        const { bot } = await created.json();
        const send = performance.now();
        const prompt = "Local reference chat qualification";
        const accepted = await request("/api/bots/" + bot.id + "/messages", { text: prompt });
        assert.equal(accepted.status, 202); await accepted.arrayBuffer();
        const ack = performance.now();
        let transcript;
        do {
          const response = await request("/api/bots");
          assert.equal(response.status, 200);
          const current = (await response.json()).bots.find(row => row.id === bot.id);
          if (!current.busy && current.messages.some(m => m.role === "bot" && m.text?.includes("hello from fake claude"))) {
            transcript = current.messages; break;
          }
          await delay(25);
        } while (performance.now() - send < 30000);
        assert(transcript, side + " did not produce the fixture response");
        const visible = performance.now();
        assert(transcript.some(m => m.role === "user" && m.text === prompt));
        report.samples.push({ side, startupMs: round(ready - start), createBotMs: round(send - ready), sendAckMs: round(ack - send), sendToSettledReplyMs: round(visible - send) });
      } finally { await server.close(); }
    }
    report.host.loadEnd = os.loadavg();
    report.mediansMs = {};
    for (const side of Object.keys(roots)) {
      const rows = report.samples.filter(s => s.side === side);
      report.mediansMs[side] = Object.fromEntries(Object.keys(rows[0]).filter(k => k !== "side").map(k => [k, rows.map(r => r[k]).sort((a,b) => a-b)[1]]));
    }
    writeFileSync(destination, JSON.stringify(report, null, 2) + "\n");
  }
} finally { rmSync(workspace, { force: true, recursive: true }); }
