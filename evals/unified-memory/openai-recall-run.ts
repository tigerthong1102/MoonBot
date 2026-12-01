import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { devNull } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import type { createAiTwinPreview } from "../../server/ai-twin-preview.ts";
import { evaluateRecall, openAiWriter } from "./openai-recall.ts";
import { corpusSha256 } from "./predictions.ts";
import type { MemoryCase } from "./score.ts";

if (process.argv.length !== 3 || !["--context", "--question-only", "--accounting"].includes(process.argv[2]!)) throw new Error("choose --context, --question-only or --accounting");
const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error("OPENAI_API_KEY is required");
const contextual = process.argv[2] === "--context", accounting = process.argv[2] === "--accounting", model = "gpt-6-luna";
const corpusPath = new URL(contextual ? "./context-cases.json" : accounting ? "./accounting-cases.json" : "./cases.json", import.meta.url);
const bytes = readFileSync(corpusPath);
const corpus = JSON.parse(bytes.toString("utf8")) as { version: number; cases: MemoryCase[] };
if (corpus.cases.length !== (contextual ? 260 : accounting ? 40 : 96)) throw new Error("unexpected corpus size");
const root = fileURLToPath(new URL("../../", import.meta.url));
const runtimeRoot = resolve(process.env.OMB_EVAL_RUNTIME_ROOT ?? root);
const gitEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: "0" };
const git = (directory: string, args: string[]) => execFileSync("git", ["-c", "core.fsmonitor=false", "-c", `safe.directory=${directory}`, "-C", directory, ...args], { encoding: "utf8", env: gitEnv });
const commonDir = (directory: string) => realpathSync(resolve(directory, git(directory, ["rev-parse", "--git-common-dir"]).trim()));
if (commonDir(root) !== commonDir(runtimeRoot)) throw new Error("runtime checkout must belong to this repository");
const commit = git(runtimeRoot, ["rev-parse", "HEAD"]).trim(), adapterCommit = git(root, ["rev-parse", "HEAD"]).trim();
const dirty = Boolean(git(runtimeRoot, ["status", "--porcelain"]).trim() || git(root, ["status", "--porcelain"]).trim());
if (dirty) throw new Error("commit or isolate local changes before running the model evaluation");
const preview = pathToFileURL(join(runtimeRoot, "server", "ai-twin-preview.ts")), adapter = new URL("./openai-recall.ts", import.meta.url), runner = new URL("./openai-recall-run.ts", import.meta.url);
const previewSha256 = corpusSha256(readFileSync(preview)), adapterSha256 = corpusSha256(readFileSync(adapter)), runnerSha256 = corpusSha256(readFileSync(runner));
const factory = (await import(preview.href) as { createAiTwinPreview: typeof createAiTwinPreview }).createAiTwinPreview;
const writer = openAiWriter(key, model, corpus.cases.length * 2);
const predictions = await evaluateRecall(corpus.cases, writer.generateText, factory);
const changedDuringRun = commit !== git(runtimeRoot, ["rev-parse", "HEAD"]).trim() || adapterCommit !== git(root, ["rev-parse", "HEAD"]).trim() ||
  Boolean(git(runtimeRoot, ["status", "--porcelain"]).trim() || git(root, ["status", "--porcelain"]).trim()) ||
  previewSha256 !== corpusSha256(readFileSync(preview)) || adapterSha256 !== corpusSha256(readFileSync(adapter)) || runnerSha256 !== corpusSha256(readFileSync(runner)) ||
  corpusSha256(bytes) !== corpusSha256(readFileSync(corpusPath));
console.log(JSON.stringify({ corpusVersion: corpus.version, corpusSha256: corpusSha256(bytes), metadata: {
  kind: "declared-openai-direct", provider: "OpenAI", model, commit, adapterCommit, dirty, changedDuringRun, previewSha256, adapterSha256, runnerSha256,
  generatedAt: new Date().toISOString(), ...writer.stats(),
}, predictions }, null, 2));
