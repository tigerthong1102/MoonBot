import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";
import { parse } from "yaml";
import { electronBatches, runElectronTests } from "./ci-electron-tests.mjs";
import { inventory } from "./ci-discovery.mjs";
import { nativeRequired } from "./ci-native.mjs";
import { checkpointJobs, completeJobs, integrationPassed, verifiedCommit, ciOutputs, MAIN_SCOPE, WINDOWS_OS, moveLinuxIntoStatic } from "./ci-scope.mjs";

it("requires the dedicated Workers journey alongside nested commercial fixtures", () => {
  const file = "apps/ai-pilot/commercial/scripts/account-journey.test.mjs";
  const workflow = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
  expect(inventory([file], new Set())[file]).toBe("control-plane");
  expect(workflow.jobs["control-plane"].steps).toContainEqual(expect.objectContaining({ run: "node --test " + file }));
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
  const check = (required, result, ios = result) => spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: { RESULTS: JSON.stringify({ scope: { result: "success", outputs: { required } }, catalogs: { result }, android: { result }, ios: { result: ios } }) },
  }).status;
  expect(check("true", "success")).toBe(0);
  expect(check("false", "skipped")).toBe(0);
  expect(check("", "skipped")).toBe(1);
  for (const state of ["cancelled", "skipped", "failure", "neutral"]) expect(check("true", "success", state)).toBe(1);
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
