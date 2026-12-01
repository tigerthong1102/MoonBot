import { readFileSync } from "node:fs";
import { corpusSha256, readPredictions } from "./predictions.ts";
import { score, type MemoryCase } from "./score.ts";

const args = process.argv.slice(2);
const contextual = args[0] === "--context";
const accounting = args[0] === "--accounting";
if (contextual || accounting) args.shift();
if (args.length > 1) throw new Error("expected at most one prediction file");
const bytes = readFileSync(new URL(contextual ? "./context-cases.json" : accounting ? "./accounting-cases.json" : "./cases.json", import.meta.url));
const corpus = JSON.parse(bytes.toString("utf8")) as { version: number; cases: MemoryCase[] };
const digest = corpusSha256(bytes);
const predictionPath = args[0];
const envelope: unknown = predictionPath ? JSON.parse(readFileSync(predictionPath, "utf8")) : undefined;
const predictions = predictionPath ? readPredictions(envelope, corpus.version, digest) : [];
const metadata = envelope && typeof envelope === "object" && !Array.isArray(envelope) ? (envelope as Record<string, unknown>).metadata : undefined;
const declaredFake = Boolean(metadata && typeof metadata === "object" && !Array.isArray(metadata) && (metadata as Record<string, unknown>).kind === "deterministic-fake");
const run = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : undefined;
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const commit = (value: unknown) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value) ? value : null;
const collection = run?.kind === "declared-openai-direct" ? {
  model: run.model === "gpt-6-luna" ? run.model : "UNVERIFIED",
  commit: commit(run.commit), adapterCommit: commit(run.adapterCommit),
  calls: count(run.calls), inputTokens: count(run.inputTokens), outputTokens: count(run.outputTokens),
  usageIncomplete: run.usageIncomplete !== false, stopped: run.stopped !== false,
  stopStatus: count(run.stopStatus), changedDuringRun: run.changedDuringRun !== false, dirty: run.dirty !== false,
} : undefined;
const provenance = !predictionPath ? "NOT_RUN" : declaredFake ? "DECLARED_SYNTHETIC_FAKE_NOT_MODEL" : "UNVERIFIED";
const scored = score(corpus.cases, predictions);
const status = collection && scored.status === "COMPLETE" && (collection.dirty || collection.changedDuringRun) ? "INVALID_RUN" : scored.status;
console.log(JSON.stringify({ corpus: contextual ? "context" : accounting ? "accounting" : "question-only", corpusVersion: corpus.version, corpusSha256: digest, provenance, ...(collection && { collection }), ...scored, status }, null, 2));
