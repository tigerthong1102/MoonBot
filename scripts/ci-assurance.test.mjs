import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";
import { parse } from "yaml";
import { electronBatches, runElectronTests } from "./ci-electron-tests.mjs";
import { interpolate } from "./testing/github-expression.ts";
import { inventory } from "./ci-discovery.mjs";
import { canRecordPr, testedMerge } from "./ci-pr-base.mjs";
import { nativeRequired } from "./ci-native.mjs";
import { checkpointJobs, completeJobs, integrationPassed, verifiedCommit, ciOutputs, MAIN_SCOPE, WINDOWS_OS, moveLinuxIntoStatic } from "./ci-scope.mjs";

it("requires the dedicated Workers journey alongside nested commercial fixtures", () => {
  const file = "apps/ai-pilot/commercial/scripts/account-journey.test.mjs";
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  expect(inventory([file], new Set())[file]).toBe("control-plane");
  expect(workflow.jobs["control-plane"].steps).toContainEqual(expect.objectContaining({ run: "node --test " + file }));
});

it("runs the Inbox scanner socket tests in the control-plane job", () => {
  const file = "inbox/scanner/server.test.mjs";
  const path = "cloudflare/control-plane/" + file;
  const manifest = JSON.parse(readFileSync(new URL("../cloudflare/control-plane/package.json", import.meta.url), "utf8"));
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  expect(inventory([path], new Set())[path]).toBe("control-plane");
  expect(manifest.scripts.test).toContain("node --test " + file);
  expect(workflow.jobs["control-plane"].steps).toContainEqual(expect.objectContaining({ run: "pnpm control-plane:test" }));
});

it("runs the standalone phone preview test during preflight", () => {
  const file = "cloudflare/phone-preview/tunnel.test.mjs";
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  expect(inventory([file], new Set())[file]).toBe("static");
  expect(workflow.jobs.static.steps).toContainEqual(expect.objectContaining({ run: "node --test " + file }));
});

it("routes nested and renamed tests and reports unmatched tests", () => {
  for (const file of ["cloudflare/startupbot-accounts/web.test.ts", "cloudflare/startupbot-accounts/ui/session.test.ts"]) {
    expect(inventory([file], new Set())[file]).toBe("account-page");
  }
  const root = "apps/ai-pilot/commercial/";
  for (const file of ["provider/new.test.mjs", "nested/api/renewal.spec.ts", "scripts/new.test.mjs", "renamed.test.cjs"]) {
    expect(inventory([root + file], new Set())[root + file]).toBe("commercial");
  }
  for (const file of ["another/provider.test.ts", root + "new.spec.tsx", "relay/test/new/sub.test.ts"]) {
    expect(inventory([file], new Set())[file]).toBe("unassigned");
  }
});

it("requires mobile compatibility through backend, unknown and mixed changes", () => {
  expect(nativeRequired(["docs/ci.md", "README.md"])).toBe(false);
  expect(nativeRequired([])).toBe(true);
  for (const file of ["server/index.ts", "apps/ai-pilot/commercial/service.mjs", "new/protocol", "cloudflare/startupbot-accounts/web.ts", "shared/model.ts", "ios/new.swift"]) {
    expect(nativeRequired([...Array(310).fill("docs/ci.md"), file])).toBe(true);
  }
});

it("executes the native verdict including intentional and unexpected skips", () => {
  const workflow = parse(readFileSync(new URL("../.github/workflows/startupbot-vietnamese.yml", import.meta.url), "utf8"));
  expect(workflow.on.pull_request.paths).toBeUndefined();
  expect(workflow.jobs.gate.if).toBe("${{ !cancelled() }}");
  const code = workflow.jobs.gate.steps[0].run.split("'")[1];
  const { gate } = workflow.jobs;
  expect(gate.needs).toEqual(["scope", "catalogs", "android", "ios", "swift", "simulator"]);
  const check = (event, required, changes = {}) => {
    const expected = required === "true" ? "success" : "skipped";
    const jobs = Object.fromEntries(gate.needs.map(name => [name, { result: expected }]));
    jobs.scope = { result: "success", outputs: { required } };
    if (event === "schedule" || event === "workflow_dispatch") {
      jobs.swift.result = jobs.simulator.result = "skipped";
    }
    return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      env: { GITHUB_EVENT_NAME: event, RESULTS: JSON.stringify({ ...jobs, ...changes }) },
    }).status;
  };
  for (const event of ["pull_request", "merge_group", "schedule", "workflow_dispatch"]) {
    expect(check(event, "true")).toBe(0);
    expect(check(event, "false")).toBe(0);
    expect(check(event, "")).toBe(1);
  }
  for (const job of ["ios", "swift", "simulator"]) {
    for (const result of ["cancelled", "skipped", "failure", "neutral", "abandoned", "timed_out", undefined]) {
      expect(check("pull_request", "true", { [job]: { result } })).toBe(1);
    }
  }
  expect(check("merge_group", "true", { simulator: { result: "failure" } })).toBe(1);
  expect(check("schedule", "true", { ios: { result: "skipped" } })).toBe(1);
});

it("allows an Intel desktop update smoke only on explicit manual dispatch", () => {
  const workflow = parse(readFileSync(new URL("../.github/workflows/desktop-update-smoke.yml", import.meta.url), "utf8"));
  const job = workflow.jobs.packaged;
  const runners = (event_name, macos_runner) => job.strategy.matrix.os.map(entry => {
    const github = { event_name };
    const os = interpolate(entry, { github, inputs: { macos_runner } });
    return interpolate(job["runs-on"], { github, matrix: { os } });
  });
  expect(workflow.on.workflow_dispatch.inputs.macos_runner.default).toBe("macos-26");
  for (const event of ["pull_request", "merge_group", "workflow_dispatch"]) {
    expect(runners(event)).toEqual(["macos-26", "windows-latest"]);
    expect(runners(event, "macos-26-intel")).toEqual([event === "workflow_dispatch" ? "macos-26-intel" : "macos-26", "windows-latest"]);
  }
});

it("runs Twin and Zalo macOS pull request checks on Apple Silicon", () => {
  for (const [file, name] of [["twin-review-window", "review-window"], ["zalo-qualification", "lab"]]) {
    const job = parse(readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), "utf8")).jobs[name];
    const runners = event_name => job.strategy.matrix.os.map(entry => {
      const github = { event_name };
      return interpolate(job["runs-on"], { github, matrix: { os: interpolate(entry, { github }) } });
    });
    const linux = name === "lab" ? "ubuntu-latest" : "ubuntu-24.04";
    expect(runners("pull_request").sort()).toEqual(["macos-26", linux, "windows-latest"]);
    if (name === "lab") expect(runners("workflow_dispatch")).toContain("macos-15");
  }
});

it("reuses only pinned Swift dependencies and limits cache writes to the main schedule", () => {
  const { jobs: { ios, simulator } } = parse(readFileSync(new URL("../.github/workflows/startupbot-vietnamese.yml", import.meta.url), "utf8"));
  const caches = ios.steps.filter(step => step.uses?.startsWith("actions/cache/"));
  expect(caches).toHaveLength(2);
  const [restore, save] = caches;
  expect(restore.uses).toMatch(/^actions\/cache\/restore@[a-f0-9]{40}$/);
  expect(save.uses).toBe(restore.uses.replace("/restore@", "/save@"));
  expect(restore.with).toEqual({
    path: "${{ runner.temp }}/DerivedData/SourcePackages",
    key: "ios-spm-17C52-v1-${{ hashFiles('ios/Package.resolved', 'ios/Package.swift', 'ios/project.yml') }}",
  });
  expect(save.with).toEqual({ path: restore.with.path, key: "${{ steps.packages.outputs.cache-primary-key }}" });
  expect(save.if).toBe("github.event_name == 'schedule' && github.ref == 'refs/heads/main' && steps.packages.outputs.cache-hit != 'true' && steps.packages.outputs.cache-primary-key != ''");
  const build = ios.steps.find(step => step.run?.includes("build_for_testing.py"));
  expect(ios.steps.indexOf(restore)).toBeLessThan(ios.steps.findIndex(step => step.run === "swift test"));
  expect(ios.steps.indexOf(save)).toBeGreaterThan(ios.steps.indexOf(build));
  expect(build.if).toBeUndefined();
  expect(build.run).toContain("-skipPackageUpdates -onlyUsePackageVersionsFromResolvedFile");
  expect(build.run).toContain("settings+=(-jobs 4)");
  expect(simulator.steps.some(step => step.uses?.startsWith("actions/cache"))).toBe(false);
});

it("keeps every PR and merge group iOS attempt on Apple Silicon with the validated simulator", () => {
  const { jobs: { ios, simulator, swift } } = parse(readFileSync(new URL("../.github/workflows/startupbot-vietnamese.yml", import.meta.url), "utf8"));
  const fullSwift = ios.steps.find(step => step.run === "swift test");
  const plan = ios.steps.find(step => step.id === "plan");
  for (const event_name of ["pull_request", "merge_group", "schedule", "workflow_dispatch"]) {
    const sharded = event_name === "pull_request" || event_name === "merge_group";
    for (const run_attempt of ["1", "2", "3"]) {
      const github = { event_name, run_attempt };
      for (const required of ["true", "false"]) {
        const needs = { scope: { outputs: { required } } };
        const enabled = job => interpolate("${{ " + job.if + " }}", { github, needs });
        expect(enabled(ios)).toBe(required === "true");
        expect(enabled(simulator)).toBe(sharded && required === "true");
        expect(enabled(swift)).toBe(sharded && required === "true");
        expect(enabled(fullSwift)).toBe(!sharded);
        expect(enabled(plan)).toBe(sharded);
      }
    }
  }
  expect(ios.strategy).toBeUndefined();
  expect(swift.needs).toBe("scope");
  expect(swift.steps.at(-1).run).toBe("swift test");
  expect(simulator.needs).toEqual(["scope", "ios"]);
  expect(simulator.strategy).toEqual({
    "fail-fast": false, "max-parallel": 5, matrix: { shard: "${{ fromJSON(needs.ios.outputs.shards) }}" },
  });
  for (const job of [ios, swift, simulator]) {
    expect(job["runs-on"]).toBe("macos-26");
    expect(job["timeout-minutes"]).toBe(130);
    expect(job.env.DEVELOPER_DIR).toBe("/Applications/Xcode_26.2.app/Contents/Developer");
    const toolchain = job.steps[job === simulator ? 0 : 1];
    expect(toolchain).toEqual(ios.steps[1]);
    expect(toolchain.name).toBe("Verify hosted iOS toolchain");
    expect(job["continue-on-error"]).toBeUndefined();
  }
  const boot = ios.steps.find(step => step.run?.includes("simctl create"));
  expect(simulator.steps[1]).toEqual(boot);
  expect(simulator.steps.some(step => step.uses?.startsWith("actions/checkout"))).toBe(false);
  for (const fragment of ["runtime=com.apple.CoreSimulator.SimRuntime.iOS-26-2",
    "device=com.apple.CoreSimulator.SimDeviceType.iPhone-16e", 'simctl create StartupBot-Vietnamese "$device" "$runtime"']) {
    expect(boot.run).toContain(fragment);
  }
  const build = ios.steps.find(step => step.run?.includes("build_for_testing.py"));
  expect(ios.steps.indexOf(fullSwift)).toBeGreaterThan(1);
  expect(ios.steps.indexOf(build)).toBeGreaterThan(ios.steps.indexOf(fullSwift));
  expect(ios.steps.indexOf(plan)).toBeGreaterThan(ios.steps.indexOf(build));
  expect(build.run).toContain("xcodebuild test-without-building");
  expect(build.run).toContain("-parallel-testing-enabled NO");
  expect(plan.run).toContain("run_simulator.py plan");
  expect(plan.run).toContain('tar -cf - run_simulator.py -C "$build" Products plan.json');
  expect(plan.run).toContain('plutil -replace StartupBotUITests.PreferredScreenCaptureFormat -string screenshots "$build"/Products/*.xctestrun');
  expect(plan.run.indexOf("plutil -replace")).toBeLessThan(plan.run.indexOf("run_simulator.py plan"));
  expect(build.run).not.toContain("PreferredScreenCaptureFormat");
  const test = simulator.steps.find(step => step.run?.includes("run_simulator.py test"));
  expect(test.env.COUNT).toBe("${{ strategy.job-total }}");
  expect(test.env.INDEX).toBe("${{ strategy.job-index }}");
  expect(test.env.DIGEST).toBe("${{ needs.ios.outputs.digest }}");
  expect(test.run.indexOf("shasum -a 256")).toBeGreaterThan(-1);
  expect(test.run.indexOf("tar -xzf")).toBeGreaterThan(test.run.indexOf("shasum -a 256"));
  expect(test.run.indexOf('cd "$RUNNER_TEMP"')).toBeGreaterThan(test.run.indexOf("shasum -a 256"));
  expect(test.run.indexOf("run_simulator.py test")).toBeGreaterThan(test.run.indexOf("tar -xzf"));
  expect(simulator.steps.at(-1).with.name).toContain("strategy.job-index");
  for (const step of [build, test]) expect(step.run).toContain('simctl bootstatus "$SIMULATOR_ID" -b');
});

it.skipIf(process.platform === "win32")("rejects a missing or incompatible iOS toolchain before any build", () => {
  const { jobs: { ios } } = parse(readFileSync(new URL("../.github/workflows/startupbot-vietnamese.yml", import.meta.url), "utf8"));
  const guard = ios.steps.find(step => step.name === "Verify hosted iOS toolchain").run;
  const env = { RUNNER_ENVIRONMENT: "github-hosted", ARCH: "arm64", XCODE: "Xcode 26.2\nBuild version 17C52", OS_SDK: "26.2", SIM_SDK: "26.2", XCRUN_RC: "0" };
  const stubs = [
    'uname() { test "$*" = "-m" && echo "$ARCH"; }',
    'xcodebuild() { test "$*" = "-version" && printf "%s\\n" "$XCODE"; }',
    'xcrun() { case "$*" in "--sdk iphoneos --show-sdk-version") echo "$OS_SDK";; "--sdk iphonesimulator --show-sdk-version") echo "$SIM_SDK";; *) return 2;; esac; return "$XCRUN_RC"; }',
  ].join("\n");
  const exec = changes => spawnSync("/bin/bash", ["-euc", stubs + "\n" + guard], { env: { ...env, ...changes } }).status;
  expect(exec({})).toBe(0);
  for (const mismatch of [{ RUNNER_ENVIRONMENT: "self-hosted" }, { ARCH: "x86_64" }, { ARCH: "" },
    { XCODE: "Xcode 26.2\nBuild version 17C99" }, { XCODE: "Xcode 26.3\nBuild version 17C529" },
    { OS_SDK: "26.1" }, { SIM_SDK: "" }, { XCRUN_RC: "1" }]) expect(exec(mismatch)).toBe(1);
});

it("requires each expected job once, even when the aggregate is green", async () => {
  const names = checkpointJobs(true);
  const jobs = names.map(name => ({ name, conclusion: "success" }));
  expect(completeJobs(names, jobs)).toBe(true);
  for (const job of jobs) {
    const rest = jobs.filter(row => row !== job);
    expect(completeJobs(names, rest)).toBe(false);
    for (const conclusion of ["failure", "skipped", "cancelled"]) expect(completeJobs(names, [...rest, { ...job, conclusion }])).toBe(false);
  }
  const run = { event: "schedule", head_sha: "a", head_branch: "main", conclusion: "success", status: "completed",
    id: 10, run_attempt: 2, path: ".github/workflows/ci.yml" };
  const check = overrides => verifiedCommit("a", ["schedule"], [{ ...run, ...overrides }], async path => {
    expect(path).toContain("/attempts/2/jobs");
    return { total_count: jobs.length, jobs: jobs.map(job => ({ ...job, head_sha: "a", status: "completed", run_id: 10, run_attempt: 2 })) };
  });
  expect(await check({})).toBe(true);
  for (const override of [{ event: "pull_request" }, { path: ".github/workflows/docker.yml" }, { head_sha: "b" },
    { conclusion: "cancelled" }, { head_branch: "feature" }]) expect(await check(override)).toBe(false);
});

it("labels desktop downloads using the revision actually checked out", () => {
  const { jobs } = parse(readFileSync(new URL("../.github/workflows/package-linux.yml", import.meta.url), "utf8"));
  for (const job of [jobs.macos, jobs.windows]) {
    const checkout = job.steps.find(step => step.uses?.startsWith("actions/checkout@"));
    const downloads = job.steps.filter(step => step.with?.name?.includes("-INTERNAL-"));
    expect(downloads.length).toBeGreaterThan(0);
    expect(checkout.with.ref).toBe("${{ inputs.ref || github.sha }}");
    for (const step of downloads) expect(step.with.name).toContain("steps." + checkout.id + ".outputs.commit");
  }
});

it("rejects stale PR bases, missing jobs, cancelled replacements and movement during verification", async () => {
  const { verifyPr } = await import("./ci-pr-verdict.mjs");
  const head = { sha: "a".repeat(40) };
  const base = { ref: "main", sha: "b".repeat(40) };
  const pr = { number: 5, state: "open", draft: false, head, base };
  function check(fault) {
    let reads = 0;
    return verifyPr(5, path => {
      if (path === "/pulls/5") return ++reads > 1 && fault === "moved" ? { ...pr, head: base } : pr;
      if (path === "/branches/main") return { commit: base };
      if (path.startsWith("/compare/")) return { status: fault === "diverged" ? "diverged" : "ahead" };
      const common = { head_sha: head.sha, status: "completed", conclusion: "success", run_attempt: 1 };
      if (path.startsWith("/actions/workflows/")) {
        const file = path.split("/")[3];
        const run = { ...common, path: ".github/workflows/" + file, id: file === "ci.yml" ? 1 : 2,
          event: "pull_request", pull_requests: [{ ...pr, base: fault === "old" ? head : base }], run_number: 1 };
        return { workflow_runs: [run, ...(fault === "cancel" ? [{ ...run, run_number: 2, conclusion: "cancelled" }] : [])] };
      }
      const id = Number(path.split("/")[3]);
      const jobs = (id === 1 ? ["preflight", "CI"] : ["scope", "Native compatibility"]).map(name => ({ ...common, name, run_id: id }));
      if (id === 1 && fault?.startsWith("boat")) {
        jobs[0].name = "preflight + Linux tests (Boat)";
        if (fault === "boat-skipped") jobs[0].conclusion = "skipped";
        if (fault === "boat-no-gate") jobs.pop();
        if (fault === "boat-both") jobs.push({ ...jobs[0], name: "preflight" });
      }
      if (fault === "skipped") jobs[1].conclusion = "skipped";
      return { jobs, total_count: fault === "truncated" ? 3 : jobs.length };
    });
  }
  await expect(check()).resolves.toMatchObject({ head: head.sha, base: base.sha });
  await expect(check("boat")).resolves.toMatchObject({ head: head.sha, base: base.sha });
  for (const fault of ["boat-skipped", "boat-no-gate", "boat-both", "diverged", "old", "cancel", "skipped", "truncated", "moved"]) await expect(check(fault)).rejects.toThrow();
});

it("requires the successful consolidated plan check, Windows shards and all remaining smokes on Boat", () => {
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  const step = workflow.jobs.static.steps.find(row => row.name === "Verify consolidated Linux integration");
  const plan = moveLinuxIntoStatic(ciOutputs(MAIN_SCOPE, WINDOWS_OS)).linux_lanes;
  const check = candidate => spawnSync(process.execPath, ["--input-type=module", "-e", step.run.split("'")[1]],
    { env: { PLAN: JSON.stringify(candidate) } }).status;
  expect(check(plan)).toBe(0);
  for (const change of [{ vitest: plan.vitest.slice(1) }, { evals: false }, { packaged_server: false }]) {
    expect(check({ ...plan, ...change })).toBe(1);
  }
  const jobs = checkpointJobs(false).filter(name => !/^(preflight|behavior evals|(?:vitest|packaged server smoke) \(ubuntu)/.test(name))
    .map(name => ({ name, conclusion: "success" }));
  const boat = { name: "preflight + Linux tests (Boat)", conclusion: "success", steps: [{ name: step.name, conclusion: "success" }] };
  expect(integrationPassed([...jobs, boat], false)).toBe(true);
  expect(integrationPassed([...jobs, boat], true)).toBe(false);
  expect(integrationPassed([...jobs, { ...boat, steps: [] }], false)).toBe(false);
  expect(integrationPassed([...jobs.slice(1), boat], false)).toBe(false);
});

it("runs the Windows lease probe alone and preserves failures and every other Electron test", () => {
  const files = readdirSync("electron").filter(name => name.endsWith(".node-test.mjs")).map(name => "electron/" + name);
  const lease = "electron/data-dir-lease-windows.node-test.mjs";
  const extra = "electron/new test.node-test.mjs";
  files.push(extra);
  expect(electronBatches("linux", files)).toEqual([files]);
  expect(electronBatches("darwin", files)).toEqual([files]);
  expect(() => electronBatches("win32", [extra])).toThrow("missing");
  expect(() => electronBatches("win32", [])).toThrow("No Electron");
  for (const statuses of [[1, 0], [0, 1], [null, 0], [0, 0]]) {
    const batches = [];
    const code = runElectronTests("win32", files, batch => ({ status: statuses[batches.push(batch) - 1] }));
    expect(batches[0]).toEqual([lease]);
    expect(batches[1]).toEqual(files.filter(file => file !== lease));
    expect(code).toBe(statuses.every(status => status === 0) ? 0 : 1);
  }
});

it("reuses a complete PR matrix only on the identical merge after a recent independent checkpoint", async () => {
  const before = "a".repeat(40);
  const head = "b".repeat(40);
  const after = "c".repeat(40);
  const now = Date.parse("2026-01-02T12:00:00Z");
  const repo = { full_name: "tigerthong1102/MoonBot" };
  const pr = { base: { ref: "main", repo, sha: before }, head: { repo, sha: head }, draft: false };
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  const marker = workflow.jobs.static.steps.find(step => step.name?.startsWith("Confirm complete PR integration"));
  expect(marker.if).toContain("steps.scope.outputs.integrated_pr == 'true'");
  const name = marker.name.replace("${{ github.event.pull_request.base.sha }}", before);
  const run = { id: 42, run_attempt: 1, event: "pull_request", path: ".github/workflows/ci.yml", head_sha: head,
    head_repository: repo, status: "completed", conclusion: "success", created_at: new Date(now - 60000).toISOString() };
  const jobs = checkpointJobs(false).map(job => ({ name: job, status: "completed", conclusion: "success", run_id: run.id, run_attempt: 1,
    head_sha: head, steps: job === "preflight" ? [{ name, conclusion: "success" }] : [] }));
  const verify = async (fault) => {
    const record = structuredClone(run);
    const checks = structuredClone(jobs);
    const git = args => {
      if (args[0] === "show") return (fault === "parent" ? after : before) + " " + head;
      if (args[0] === "rev-parse") return fault === "tree" && args[1].startsWith(after) ? "other" : "same";
      if (args[0] === "merge-base") return "";
      throw new Error("Unexpected git command");
    };
    if (fault === "old") record.created_at = new Date(now - 6 * 3600_000).toISOString();
    if (fault === "fork") record.head_repository.full_name = "someone/else";
    if (fault === "rerun") record.run_attempt++;
    if (fault === "branch") record.head_sha = after;
    if (fault === "failed") record.conclusion = "failure";
    if (fault === "step") checks[0].steps[0].conclusion = "skipped";
    if (fault === "stale") checks[0].steps[0].name = name.replace(before, after);
    if (fault === "missing") checks.pop();
    if (fault === "mixed") checks[1].run_attempt++;
    if (fault === "unexpected") checks.push({ ...checks[1], name: "extra", conclusion: "failure" });
    const api = async path => {
      if (path === "/actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + head + "&per_page=100") {
        return { total_count: fault === "ambiguous" ? 2 : 1, workflow_runs: [record] };
      }
      expect(path).toBe("/actions/runs/42/attempts/1/jobs?per_page=100");
      return { jobs: checks, total_count: checks.length + Number(fault === "truncated") };
    };
    const files = ["shared/plan.ts"];
    if (fault?.startsWith("path:")) files.push(fault.slice(5));
    if (!fault) {
      expect(canRecordPr(git, pr, after)).toBe(true);
      expect(canRecordPr(git, { ...pr, draft: true }, after)).toBe(false);
      expect(canRecordPr(git, { ...pr, head: { sha: head } }, after)).toBe(false);
    }
    return testedMerge({ before, after, files, git, api, now, passed: rows => integrationPassed(rows, false),
      recentBase: async sha => sha === before && fault !== "unverified" });
  };
  expect(await verify()).toBe(true);
  for (const fault of ["parent", "tree", "old", "fork", "rerun", "branch", "failed", "step", "stale", "missing", "mixed",
    "unexpected", "ambiguous", "truncated", "unverified", "path:scripts/ci-scope.mjs", "path:vite.config.ts",
    "path:cloudflare/control-plane/vitest.config.ts", "path:src/testing/setup.ts", "path:server/testing/setup.ts",
    "path:apps/ai-pilot/package.json", "path:packages/phone-protocol/tsconfig.json", "path:unknown/settings.ts"]) {
    expect(await verify(fault), fault).toBe(false);
  }
});
