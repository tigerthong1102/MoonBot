import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { devNull } from "node:os";
import { fileURLToPath } from "node:url";
import { evaluateRecall, openAiWriter } from "./openai-recall.ts";
import { corpusSha256 } from "./predictions.ts";
import type { MemoryCase } from "./score.ts";

if (process.argv.length !== 3 || !["--context", "--question-only"].includes(process.argv[2]!)) throw new Error("choose --context or --question-only");
const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error("OPENAI_API_KEY is required");
const contextual = process.argv[2] === "--context", model = "gpt-4.1-nano-2025-04-14";
const bytes = readFileSync(new URL(contextual ? "./context-cases.json" : "./cases.json", import.meta.url));
const corpus = JSON.parse(bytes.toString("utf8")) as { version: number; cases: MemoryCase[] };
if (corpus.cases.length !== (contextual ? 260 : 96)) throw new Error("unexpected corpus size");
const root = fileURLToPath(new URL("../../", import.meta.url));
const gitEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: "0" };
const git = (args: string[]) => execFileSync("git", ["-c", "core.fsmonitor=false", "-C", root, ...args], { encoding: "utf8", env: gitEnv });
const writer = openAiWriter(key, model, corpus.cases.length * 2);
const predictions = await evaluateRecall(corpus.cases, writer.generateText);
console.log(JSON.stringify({ corpusVersion: corpus.version, corpusSha256: corpusSha256(bytes), metadata: {
  kind: "declared-openai-direct", provider: "OpenAI", model, commit: git(["rev-parse", "HEAD"]).trim(), dirty: Boolean(git(["status", "--porcelain"]).trim()),
  previewSha256: corpusSha256(readFileSync(new URL("../../server/ai-twin-preview.ts", import.meta.url))),
  adapterSha256: corpusSha256(readFileSync(new URL("./openai-recall.ts", import.meta.url))),
  generatedAt: new Date().toISOString(), ...writer.stats(),
}, predictions }, null, 2));
