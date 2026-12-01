import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { twinLessonKey } from "../../server/ai-twin-lessons.ts";
import { lexicalCandidates } from "./lexical-retrieval.ts";
import { padCases } from "./lexical-cases.ts";
import type { MultiCase } from "./multi-recall.ts";

const corpusBytes = readFileSync(new URL("./accounting-multi.json", import.meta.url));
const corpus = JSON.parse(corpusBytes.toString("utf8")) as { cases: MultiCase[] };
const samples = padCases(corpus.cases);

const times: number[] = [];
let positives = 0, exactRetained = 0, top5Retained = 0, top10Retained = 0, ambiguous = 0, baselineBytes = 0, top10Bytes = 0;
for (const item of samples) {
  const eligible = item.candidates.filter(candidate => candidate.allowProvider);
  const start = performance.now();
  const top5 = lexicalCandidates(item.query, item.candidates, 5);
  const top10 = lexicalCandidates(item.query, item.candidates, 10);
  times.push(performance.now() - start);
  const duplicate = new Set(item.candidates.map(candidate => twinLessonKey(candidate.question))).size !== item.candidates.length;
  if (duplicate) ambiguous++;
  if (item.expected !== null) {
    positives++;
    if (!duplicate && item.candidates.some(candidate => candidate.id === item.expected && twinLessonKey(candidate.question) === twinLessonKey(item.query))) exactRetained++;
    if (top5.includes(item.expected)) top5Retained++;
    if (top10.includes(item.expected)) top10Retained++;
  }
  if (!duplicate) {
    baselineBytes += Buffer.byteLength(JSON.stringify(eligible.map(candidate => candidate.question)));
    top10Bytes += Buffer.byteLength(JSON.stringify(eligible.filter(candidate => top10.includes(candidate.id)).map(candidate => candidate.question)));
  }
}
times.sort((a, b) => a - b);
const percentile = (fraction: number) => times[Math.ceil(times.length * fraction) - 1] ?? 0;
console.log(JSON.stringify({ provenance: "PUBLIC_SYNTHETIC_NOT_INDEPENDENT", corpusSha256: createHash("sha256").update(corpusBytes).digest("hex"),
  node: process.version, cases: samples.length, positives, ambiguous,
  candidatesPerCase: { min: Math.min(...samples.map(item => item.candidates.length)), max: Math.max(...samples.map(item => item.candidates.length)) },
  exactRetained, top5Retained, top10Retained, baselineQuestionBytes: baselineBytes, top10QuestionBytes: top10Bytes,
  localTwoRankingsMs: { p50: percentile(0.5), p95: percentile(0.95) },
  limitations: "Candidate retention only; not final-answer accuracy, provider tokens, request latency or cost. Distractors are synthetic and repeated across cases.",
}, null, 2));
