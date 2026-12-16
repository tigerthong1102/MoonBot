import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BOAT_PREFLIGHT, completeJobs } from "./ci-scope.mjs";

export async function verifyPr(number, api) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid PR number");
  const path = "/pulls/" + number;
  const pr = await api(path);
  const head = pr.head.sha;
  const base = pr.base.sha;
  const main = async () => (await api("/branches/main")).commit.sha;
  if (pr.state !== "open" || pr.draft !== false || pr.base.ref !== "main" || await main() !== base ||
    ![base, head].every(value => /^[0-9a-f]{40}$/.test(value))) throw new Error("Not a current ready PR");
  if ((await api("/compare/" + base + "..." + head + "?per_page=1")).status !== "ahead") throw new Error("Refresh PR base");
  const ids = [];
  for (const [file, names] of [["ci.yml", ["CI"]], ["startupbot-vietnamese.yml", ["scope", "Native compatibility"]]]) {
    const runs = await api(`/actions/workflows/${file}/runs?event=pull_request&head_sha=${head}&per_page=100`);
    const associated = run => run.pull_requests.some(item => item.number === number && item.head.sha === head && item.base.sha === base);
    const run = runs.workflow_runs.filter(associated).sort((a, b) => b.run_number - a.run_number)[0];
    if (!run || run.path !== ".github/workflows/" + file || run.event !== "pull_request" || run.head_sha !== head ||
      run.status !== "completed" || run.conclusion !== "success" || !Number.isSafeInteger(run.run_attempt) ||
      !Number.isSafeInteger(run.id)) throw new Error("Missing current successful " + file);
    const page = await api(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    if (file === "ci.yml") {
      const preflights = page.jobs.filter(job => job.name === "preflight" || job.name === BOAT_PREFLIGHT);
      if (preflights.length !== 1) throw new Error("Expected one CI preflight");
      names.push(preflights[0].name);
    }
    if (page.total_count !== page.jobs.length || !completeJobs(names, page.jobs) || page.jobs.some(job =>
      job.status !== "completed" || job.head_sha !== head || job.run_id !== run.id || job.run_attempt !== run.run_attempt))
      throw new Error("Incomplete " + file);
    ids.push([run.id, run.run_attempt]);
  }
  const latest = await api(path);
  if (latest.head.sha !== head || latest.base.sha !== base || latest.base.ref !== "main" || latest.state !== "open" ||
    latest.draft !== false || await main() !== base) throw new Error("PR changed while checking");
  return { number, head, base, ids };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await verifyPr(Number(process.argv[2]), path => JSON.parse(execFileSync("gh",
    ["api", "repos/tigerthong1102/MoonBot" + path], { encoding: "utf8", timeout: 30000, maxBuffer: 16e6 }))));
}
