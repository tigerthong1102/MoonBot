import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const repo = "tigerthong1102/MoonBot";
const id = /^[0-9a-f]{40}$/;

// Strict branch protection needs the actual PR head to contain main. HEAD in
// Actions is the synthetic merge and already includes the base even on a stale PR.
export function checkPrBase() {
  if (process.env.GITHUB_EVENT_NAME !== "pull_request" || process.env.GITHUB_BASE_REF !== "main"
    || process.env.GITHUB_REPOSITORY !== repo) return;
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  if (pr?.base?.ref !== "main" || pr.draft || pr.labels?.some(label => label.name === "full-ci")) return;
  const head = pr.head?.sha;
  const base = pr.base.sha;
  if (![base, head].every(sha => typeof sha === "string" && id.test(sha))) return;
  for (const target of [base, "refs/remotes/origin/main"]) {
    const result = spawnSync("git", ["merge-base", "--is-ancestor", target, head], { timeout: 15_000 });
    if (result.status === 1) {
      throw new Error("PR is behind main. Refresh this branch when it is next to merge. Re-running the same commit cannot fix it.");
    }
  }
}

export function identicalMerge(git, base, head, merge) {
  if (![base, head, merge].every(sha => typeof sha === "string" && id.test(sha))) return false;
  const parents = git(["show", "-s", "--format=%P", merge]).trim();
  return parents === base + " " + head
    && git(["rev-parse", merge + "^{tree}"]).trim() === git(["rev-parse", head + "^{tree}"]).trim();
}

export function canRecordPr(git, pr, sha) {
  return pr.base.ref === "main" && pr.base.repo?.full_name === repo && pr.head.repo?.full_name === repo
    && pr.draft === false && identicalMerge(git, pr.base.sha, pr.head.sha, sha);
}

function isApplicationFile(path) {
  if (!/^(?:android|apps|cloudflare|electron|ios|packages|server|shared|src)\//.test(path)) return false;
  if (/(?:^|\/)(?:\.|testing\/|scripts\/|(?:vite|vitest|tsconfig|package|pnpm-|jest|playwright)(?:\.|-|$)|[^/]+\.config\.)/i.test(path)) return false;
  return /\.(?:[cm]?[jt]sx?|css|html|json|kt|strings|swift|xml)$/.test(path);
}

export async function testedMerge({ before, after, files, git, api, passed, recentBase, now = Date.now() }) {
  if (!files.length || !files.every(isApplicationFile)) return false;
  const [, head] = git(["show", "-s", "--format=%P", after]).trim().split(" ");
  if (!identicalMerge(git, before, head, after)) return false;
  git(["merge-base", "--is-ancestor", before, head]);
  const page = await api("/actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + head + "&per_page=100");
  if (page.total_count !== 1 || page.workflow_runs.length !== 1) return false;
  const run = page.workflow_runs[0];
  const age = now - Date.parse(run.created_at);
  if (run.event !== "pull_request" || run.path !== ".github/workflows/ci.yml" || run.head_sha !== head
    || run.head_repository?.full_name !== repo || run.status !== "completed" || run.conclusion !== "success"
    || !(age >= 0 && age < 6 * 3600_000) || !Number.isSafeInteger(run.id) || run.id <= 0 || run.run_attempt !== 1) return false;
  const { jobs, total_count } = await api("/actions/runs/" + run.id + "/attempts/1/jobs?per_page=100");
  if (jobs.length !== total_count || jobs.some(job => job.run_id !== run.id || job.run_attempt !== 1
    || job.head_sha !== head || job.status !== "completed") || !passed(jobs)) return false;
  const proof = jobs.find(job => job.name === "preflight")?.steps?.filter(step =>
    step.name === "Confirm complete PR integration on " + before);
  if (proof?.length !== 1 || proof[0].conclusion !== "success" || !await recentBase(before)) return false;
  console.log("CI scope: identical integration passed on PR run " + run.id + "/1 at " + head);
  return true;
}
