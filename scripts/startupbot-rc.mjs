import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkpointJobs, completeJobs } from "./ci-scope.mjs";
import { judgeRun } from "./release-ci.mjs";

const repository = "tigerthong1102/MoonBot";
export const controls = [
  "dependencies-licenses", "security-review", "authorization-tenant-isolation", "privacy-deletion-backup",
  "prompt-injection", "Paddle-sandbox", "payOS", "OpenRouter-bounded", "commercial-reconciliation",
  "refund-dispute-cancellation", "onboarding-entitlements", "multi-agent-budget", "OPC-Ken-human-quality",
  "personal-company-memory-revocation", "device-handoff-offline", "signing-notarization", "identity-updater-rollback",
  "physical-iOS", "physical-Android", "chat-account-switch", "install-upgrade-uninstall-recovery", "retry-review",
];
export const platforms = ["macos-arm64", "windows-x64", "linux-x64", "ios", "android"];
const hex = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const workflows = {
  ci: ["ci.yml", checkpointJobs(true)],
  native: ["startupbot-vietnamese.yml", ["scope", "catalogs", "android", "ios", "Native compatibility"]],
};

export async function qualify({ sha, manifest, signature, key, api, digest, provenance, now = Date.now() }) {
  // The verifier and the trusted public key must come from outside the untrusted candidate.
  const publicKey = createPublicKey(key);
  if (publicKey.asymmetricKeyType !== "ed25519" || !verify(null, manifest, publicKey, signature)) throw new Error("Invalid evidence signature");
  const rc = JSON.parse(manifest);
  if (!/^[0-9a-f]{40}$/.test(sha) || rc.sha !== sha || rc.repository !== repository ||
    Object.keys(rc).sort().join() !== "artifacts,controls,repository,runs,sha") throw new Error("Wrong candidate or unsupported option");
  for (const [lane, [workflow, names]] of Object.entries(workflows)) {
    const id = rc.runs[lane];
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("Missing " + lane);
    const run = await api("/actions/runs/" + id);
    const elapsed = now - Date.parse(run.created_at);
    if (run.id !== id || run.repository.full_name !== repository || run.head_repository.full_name !== repository ||
      run.path !== ".github/workflows/" + workflow || run.event !== "workflow_dispatch" ||
      run.head_sha !== sha || run.head_branch !== "rc/" + sha || run.run_attempt !== 1 ||
      run.status !== "completed" || run.conclusion !== "success" ||
      !(elapsed >= 0 && elapsed <= 7 * 86400000)) throw new Error("Unqualified " + lane);
    const page = await api("/actions/runs/" + id + "/attempts/1/jobs?per_page=100");
    if (page.total_count !== page.jobs.length || !completeJobs(names, page.jobs)
      || page.jobs.some(j => j.run_id !== id || j.run_attempt !== 1 || j.head_sha !== sha || j.status !== "completed")
      || (lane === "ci" && judgeRun(page.jobs) !== "green")) throw new Error("Incomplete " + lane);
  }
  for (const name of controls) {
    const proof = rc.controls[name];
    if (proof?.result !== "PASS" || !hex(proof.digest) || await digest(name + ".evidence") !== proof.digest) throw new Error("Missing evidence " + name);
  }
  const seen = new Set();
  if (Object.keys(rc.artifacts).length !== platforms.length) throw new Error("Unexpected distribution scope");
  for (const name of platforms) {
    const artifact = rc.artifacts[name];
    if (artifact?.sha !== sha || !hex(artifact.digest) || seen.has(artifact.digest) ||
      await digest(name + ".artifact") !== artifact.digest || !hex(artifact.provenance) ||
      await digest(name + ".provenance") !== artifact.provenance) throw new Error("Invalid artifact " + name);
    const build = await provenance(name + ".provenance");
    if (build.repository !== repository || build.sha !== sha || build.platform !== name ||
      build.digest !== artifact.digest || build.identity !== "StartupBot" || !build.builder || !build.buildId)
      throw new Error("Mismatched provenance " + name);
    seen.add(artifact.digest);
  }
  return "Technical evidence verified for " + sha + ". Publication requires separate founder authorization.";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , sha, directory, trustedKey, ...extra] = process.argv;
  if (!trustedKey || extra.length) throw new Error("Expected SHA, evidence directory and trusted public key");
  const read = name => readFileSync(resolve(directory, name));
  console.log(await qualify({
    sha, key: readFileSync(trustedKey), manifest: read("candidate.json"), signature: read("candidate.sig"),
    api: path => JSON.parse(execFileSync("gh", ["api", "repos/" + repository + path], { encoding: "utf8", timeout: 30000, maxBuffer: 16e6 })),
    provenance: name => JSON.parse(read(name)),
    async digest(name) {
      const hash = createHash("sha256");
      let size = 0;
      for await (const data of createReadStream(resolve(directory, name))) { hash.update(data); size += data.length; }
      if (!size) throw new Error("Empty evidence " + name);
      return hash.digest("hex");
    },
  }));
}
