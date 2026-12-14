import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { checkpointJobs } from "./ci-scope.mjs";
import { severity } from "./ci-freshness.mjs";
import { qualify, controls, platforms } from "./startupbot-rc.mjs";

it("escalates missing checkpoints and separates warning from stabilization", () => {
  expect([11, 12, 24, undefined, NaN].map(severity)).toEqual(["ok", "warning", "error", "error", "error"]);
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "pem" });
const sha = "a".repeat(40);
const repository = "tigerthong1102/MoonBot";
const checksum = "b".repeat(64);
const artifacts = Object.fromEntries(platforms.map((name, i) => [name, { sha, digest: String(i).repeat(64), provenance: checksum }]));
const base = {
  sha, repository, artifacts, runs: { ci: 1, native: 2 },
  controls: Object.fromEntries(controls.map(name => [name, { result: "PASS", digest: checksum }])),
};
function check({ rc = base, run = {}, omit, bad, options = {} } = {}) {
  const manifest = Buffer.from(JSON.stringify(rc));
  return qualify({
    sha, manifest, key, signature: sign(null, manifest, privateKey),
    digest: name => name.endsWith(".artifact") ? artifacts[name.split(".")[0]].digest : checksum,
    provenance: file => {
      const platform = file.split(".")[0];
      return { platform, sha, repository, digest: artifacts[platform].digest, identity: "StartupBot", builder: "fixture", buildId: "1" };
    },
    api: path => {
      const id = Number(path.split("/")[3]);
      const names = id === 1 ? checkpointJobs(true) : ["scope", "catalogs", "android", "ios", "Native compatibility"];
      const jobs = names.filter(name => name !== omit).map(name => ({
        name, run_id: id, run_attempt: 1, head_sha: sha, status: "completed", conclusion: name === bad ? "failure" : "success",
      }));
      if (path.includes("/jobs")) return { jobs, total_count: jobs.length };
      return { id, repository: { full_name: repository }, head_repository: { full_name: repository },
        head_sha: sha, head_branch: "rc/" + sha, created_at: new Date(Date.now() - 60000).toISOString(),
        path: ".github/workflows/" + (id === 1 ? "ci" : "startupbot-vietnamese") + ".yml",
        event: "workflow_dispatch", run_attempt: 1, status: "completed", conclusion: "success", ...run };
    },
    ...options,
  });
}

it("requires independent exact candidate workflows, complete matrices and signed artifact evidence", async () => {
  await expect(check()).resolves.toContain("separate founder authorization");
  for (const run of [{ head_sha: "f".repeat(40) }, { event: "pull_request" }, { path: ".github/workflows/docker.yml" },
    { status: "queued" }, { conclusion: "cancelled" }, { run_attempt: 2 }, { created_at: "2020-01-01" }]) {
    await expect(check({ run })).rejects.toThrow("Unqualified");
  }
  for (const omit of ["CI", "vitest (windows-latest, shard 16/16)", "ios", "android", "Native compatibility"]) {
    await expect(check({ omit })).rejects.toThrow("Incomplete");
  }
  await expect(check({ bad: "browser identity (macos-latest)" })).rejects.toThrow("Incomplete");
  for (const name of controls) {
    await expect(check({ rc: { ...base, controls: { ...base.controls, [name]: null } } })).rejects.toThrow(name);
  }
  await expect(check({ rc: { ...base, ship_without_ci: true } })).rejects.toThrow("unsupported");
  await expect(check({ options: { sha: "c".repeat(40) } })).rejects.toThrow("candidate");
  await expect(check({ options: { signature: Buffer.alloc(64) } })).rejects.toThrow("signature");
  await expect(check({ options: { digest: () => checksum } })).rejects.toThrow("artifact");
  await expect(check({ options: { provenance: () => ({ sha: "wrong" }) } })).rejects.toThrow("provenance");
});
