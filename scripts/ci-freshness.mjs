import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifiedCommit } from "./ci-scope.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const age = (date, now) => (now - Date.parse(date)) / 3600000;
export function severity(hours) {
  return !Number.isFinite(hours) || hours >= 24 ? "error" : hours >= 12 ? "warning" : "ok";
}

export async function report(api, now = Date.now()) {
  const tip = (await api("/branches/main")).commit.sha;
  if (!/^[a-f0-9]{40}$/.test(tip)) throw new Error("Missing main");
  const runs = async query => (await api("/actions/workflows/ci.yml/runs?branch=main&per_page=100" + query)).workflow_runs;
  const recent = await runs("");
  const nightly = await runs("&event=schedule");
  const push = recent.filter(run => run.event === "push");
  const rows = ["# Main " + tip, push.filter(r => r.conclusion === "cancelled").length + "/" + push.length + " recent pushes cancelled"];
  let failed = false;
  const pages = new Map();
  async function cached(path) {
    if (!pages.has(path)) pages.set(path, await api(path));
    return pages.get(path);
  }
  const latest = nightly.find(run => run.status === "completed");
  rows.push("Last completed nightly " + (latest ? [latest.id, latest.head_sha, latest.conclusion].join(" ") : "unknown"));
  for (const [label, candidates, events] of [
    ["Integrated", recent, ["push", "schedule", "workflow_dispatch"]],
    ["Full", recent, ["schedule", "workflow_dispatch"]],
    ["Nightly", nightly, ["schedule"]],
  ]) {
    let found;
    for (const run of candidates.filter(r => events.includes(r.event) && r.conclusion === "success").slice(0, 12)) {
      const sha = run.head_sha;
      if (!/^[a-f0-9]{40}$/.test(sha) || git("merge-base", sha, tip) !== sha) continue;
      if (!await verifiedCommit(sha, events, [run], cached)) continue;
      const { jobs } = await cached(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
      const active = jobs.filter(j => j.conclusion === "success");
      const minutes = active.reduce((n, j) => n + (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 60000, 0);
      const first = Math.min(...active.map(j => Date.parse(j.started_at)));
      const hours = age(run.updated_at, now);
      const commits = git("rev-list", "--count", sha + ".." + tip);
      const files = git("diff", "--no-renames", "--name-only", "-z", sha, tip).split("\0").filter(Boolean).length;
      rows.push(`${label} ${sha} run ${run.id}/${run.run_attempt}, ${hours.toFixed(1)}h since completion, ${commits} commits and ${files} files behind, ${Math.round(age(run.created_at, first) * 60)}m to first job, ${minutes.toFixed(1)} job minutes`);
      found = hours;
      break;
    }
    const level = severity(label === "Integrated" ? found : found - 24);
    if (level !== "ok") console.log(`::${level}::${label} checkpoint stale or unknown`);
    if (level === "error") failed = true;
    if (found === undefined) rows.push(label + " unknown in bounded history");
  }
  const output = rows.join("\n\n") + "\n";
  console.log(output);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, output);
  return failed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const api = path => JSON.parse(execFileSync("gh", ["api", "repos/tigerthong1102/MoonBot" + path],
    { encoding: "utf8", maxBuffer: 16e6, timeout: 30000 }));
  if (await report(api)) process.exitCode = 1;
}
