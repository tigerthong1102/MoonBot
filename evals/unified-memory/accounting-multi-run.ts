import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { devNull } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { createAiTwinPreview } from "../../server/ai-twin-preview.ts";
import { evaluateMulti, scoreMulti, type MultiCase } from "./multi-recall.ts";
import { openAiWriter } from "./openai-recall.ts";
import { corpusSha256 } from "./predictions.ts";

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error("OPENAI_API_KEY is required");
const bytes = readFileSync(new URL("./accounting-multi.json", import.meta.url));
const corpus = JSON.parse(bytes.toString("utf8")) as { version: number; cases: MultiCase[] };
if (corpus.version !== 1 || corpus.cases.length !== 20) throw new Error("unexpected corpus");
const root = fileURLToPath(new URL("../../", import.meta.url)), runtimeRoot = resolve(process.env.OMB_EVAL_RUNTIME_ROOT ?? root);
const gitEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: "0" };
const git = (directory: string, args: string[]) => execFileSync("git", ["-c", "core.fsmonitor=false", "-c", `safe.directory=${directory}`, "-C", directory, ...args], { encoding: "utf8", env: gitEnv });
const commonDir = (directory: string) => realpathSync(resolve(directory, git(directory, ["rev-parse", "--git-common-dir"]).trim()));
if (commonDir(root) !== commonDir(runtimeRoot)) throw new Error("runtime checkout must belong to this repository");
const commit = git(runtimeRoot, ["rev-parse", "HEAD"]).trim(), adapterCommit = git(root, ["rev-parse", "HEAD"]).trim();
if (git(runtimeRoot, ["status", "--porcelain"]).trim() || git(root, ["status", "--porcelain"]).trim()) throw new Error("commit or isolate local changes before running the model evaluation");
const preview = pathToFileURL(join(runtimeRoot, "server", "ai-twin-preview.ts"));
const adapter = new URL("./multi-recall.ts", import.meta.url), writerSource = new URL("./openai-recall.ts", import.meta.url), runner = new URL("./accounting-multi-run.ts", import.meta.url);
const previewSha256 = corpusSha256(readFileSync(preview)), adapterSha256 = corpusSha256(readFileSync(adapter));
const writerSha256 = corpusSha256(readFileSync(writerSource)), runnerSha256 = corpusSha256(readFileSync(runner));
const factory = (await import(preview.href) as { createAiTwinPreview: typeof createAiTwinPreview }).createAiTwinPreview;
const model = "gpt-6-luna", writer = openAiWriter(key, model, corpus.cases.length * 2);
const predictions = await evaluateMulti(corpus.cases, writer.generateText, factory);
const changedDuringRun = commit !== git(runtimeRoot, ["rev-parse", "HEAD"]).trim() || adapterCommit !== git(root, ["rev-parse", "HEAD"]).trim() ||
  Boolean(git(runtimeRoot, ["status", "--porcelain"]).trim() || git(root, ["status", "--porcelain"]).trim()) || previewSha256 !== corpusSha256(readFileSync(preview)) ||
  adapterSha256 !== corpusSha256(readFileSync(adapter)) || writerSha256 !== corpusSha256(readFileSync(writerSource)) || runnerSha256 !== corpusSha256(readFileSync(runner)) ||
  corpusSha256(bytes) !== corpusSha256(readFileSync(new URL("./accounting-multi.json", import.meta.url)));
const scored = scoreMulti(corpus.cases, predictions);
const status = changedDuringRun && scored.status === "COMPLETE" ? "INVALID_RUN" : scored.status;
console.log(JSON.stringify({ corpusVersion: corpus.version, corpusSha256: corpusSha256(bytes), provenance: "UNVERIFIED", metadata: {
  model, commit, adapterCommit, previewSha256, adapterSha256, writerSha256, runnerSha256, changedDuringRun, generatedAt: new Date().toISOString(), ...writer.stats(),
}, ...scored, status, predictions }, null, 2));
