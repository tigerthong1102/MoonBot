import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { padCases, shortlistCases } from "./lexical-cases.ts";
import { evaluateMulti, scoreMulti, type MultiCase } from "./multi-recall.ts";
import { openAiWriter } from "./openai-recall.ts";

const key = process.env.OPENAI_API_KEY;
const [modelArg, strategyArg, verifyArg, ...rest] = process.argv.slice(2);
const models = ["--model=gpt-6-luna", "--model=gpt-6.2-astra"];
const strategies = ["--strategy=baseline", "--strategy=top5", "--strategy=top10"];
if (!key || rest.length || !models.includes(modelArg ?? "") || !strategies.includes(strategyArg ?? "") ||
    (verifyArg !== undefined && (verifyArg !== "--verify=astra" || modelArg !== "--model=gpt-6-luna"))) throw new Error("Missing credential or invalid model/strategy");
const model = modelArg!.slice("--model=".length), strategy = strategyArg!.slice("--strategy=".length);
const root = fileURLToPath(new URL("../../", import.meta.url));
const gitEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR,
  TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
const git = (args: string[]) => execFileSync("git", ["-c", "core.fsmonitor=false", "-C", root, ...args], { encoding: "utf8", env: gitEnv }).trim();
const commit = git(["rev-parse", "HEAD"]);
if (git(["status", "--porcelain"])) throw new Error("commit or isolate local changes before running");
const bytes = readFileSync(new URL("./accounting-multi.json", import.meta.url));
const corpus = JSON.parse(bytes.toString("utf8")) as { version: number; cases: MultiCase[] };
if (corpus.version !== 1 || corpus.cases.length !== 20) throw new Error("unexpected corpus");
const samples = padCases(corpus.cases);
const input = strategy === "baseline" ? samples : shortlistCases(samples, strategy === "top5" ? 5 : 10);
const writer = openAiWriter(key, model, samples.length * 2);
const verifier = verifyArg ? openAiWriter(key, "gpt-6.2-astra", samples.length) : null;
const elapsed: number[] = [];
const inputTokens: number[] = [], outputTokens: number[] = [];
const start = performance.now(), rssBefore = process.memoryUsage().rss;
const predictions = await evaluateMulti(input, async (prompt, signal) => {
  const started = performance.now();
  const current = verifier && prompt.startsWith("Verify this possible FAQ match") ? verifier : writer;
  const before = current.stats();
  try {
    const result = await current.generateText(prompt, signal);
    const after = current.stats();
    if (!before.usageIncomplete && !after.usageIncomplete) {
      inputTokens.push(after.inputTokens - before.inputTokens);
      outputTokens.push(after.outputTokens - before.outputTokens);
    }
    return result;
  }
  finally { if (current.stats().calls > before.calls) elapsed.push(performance.now() - started); }
});
const durationMs = performance.now() - start;
const changedDuringRun = commit !== git(["rev-parse", "HEAD"]) || Boolean(git(["status", "--porcelain"]));
elapsed.sort((a, b) => a - b);
inputTokens.sort((a, b) => a - b); outputTokens.sort((a, b) => a - b);
const percentile = (values: readonly number[], fraction: number) => values[Math.ceil(values.length * fraction) - 1] ?? null;
const scored = scoreMulti(samples, predictions);
const stats = writer.stats();
const verifierStats = verifier?.stats();
const correctRetrievals = predictions.filter((prediction, index) => samples[index]!.expected !== null && prediction.selected === samples[index]!.expected).length;
const rates = model === "gpt-6.2-astra" ? { input: 8, output: 40 } : { input: 0.1, output: 0.5 };
const estimatedUsd = stats.usageIncomplete || verifierStats?.usageIncomplete ? null :
  (stats.inputTokens * rates.input + stats.outputTokens * rates.output + (verifierStats?.inputTokens ?? 0) * 8 + (verifierStats?.outputTokens ?? 0) * 40) / 1_000_000;
console.log(JSON.stringify({ corpusVersion: corpus.version, corpusSha256: createHash("sha256").update(bytes).digest("hex"),
  provenance: "PUBLIC_SYNTHETIC_NOT_INDEPENDENT", model, strategy, commit, changedDuringRun,
  status: changedDuringRun && scored.status === "COMPLETE" ? "INVALID_RUN" : scored.status, counts: scored.counts,
  usage: { primary: stats, ...(verifierStats ? { verifier: verifierStats } : {}) }, estimatedCost: { usd: estimatedUsd, usdPerCorrectRetrieval: estimatedUsd !== null && correctRetrievals ? estimatedUsd / correctRetrievals : null,
    correctRetrievals, ratesPerMillionUsd: { primary: rates, ...(verifierStats ? { verifier: { input: 8, output: 40 } } : {}) }, assumption: "standard uncached input and output; estimate, not billing" },
  modelRequestMs: { p50: percentile(elapsed, 0.5), p95: percentile(elapsed, 0.95), samples: elapsed.length },
  requestTokens: { inputP50: percentile(inputTokens, 0.5), inputP95: percentile(inputTokens, 0.95),
    outputP50: percentile(outputTokens, 0.5), outputP95: percentile(outputTokens, 0.95), samples: inputTokens.length },
  durationMs, rssBeforeBytes: rssBefore, rssAfterBytes: process.memoryUsage().rss, predictions,
}, null, 2));
