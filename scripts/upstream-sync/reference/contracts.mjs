import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const load = (file) => import(pathToFileURL(resolve(file)).href);
const pairing = await load("packages/phone-protocol/src/pairing-code.ts");
const context = await load("server/context-budget.ts");
const { ReplayBuffer } = await load("server/host/sse-replay.ts");
const contracts = {};
function check(name, actual, expected) {
  try {
    assert.deepEqual(actual, expected);
    contracts[name] = { passed: true, actual };
  } catch {
    contracts[name] = { passed: false, actual, expected };
  }
}

for (const [name, input, expected] of [
  ["manual", "7kq2 m9xd-h4tp", { kind: "code", code: "7KQ2M9XDH4TP" }],
  ["deep-link", "openmausbot://pair?code=7KQ2-M9XD-H4TP", { kind: "code", code: "7KQ2M9XDH4TP" }],
  ["email-challenge", "1234 5678", { kind: "wrong", problem: "emailCode" }],
  ["legacy-code", "123456", { kind: "wrong", problem: "oldCode" }],
  ["script-credential", "omb_sess_synthetic", { kind: "wrong", problem: "scriptKey" }],
]) check("pairing." + name, pairing.readPairingInput(input), expected);

for (const [name, link, expected] of [
  ["tls", "https://device.example.test", true],
  ["public-plaintext", "http://device.example.test", false],
  ["local-plaintext", "http://192.168.42.22", true],
  ["non-http", "file:///synthetic-device", false],
]) check("pairing.transport." + name, pairing.phoneAppAcceptsLink?.(link) ?? null, expected);

check("context.local-window", context.compactBudget(8_000), 6_400);
check("context.native-cap", context.compactBudget(100_000, 0.7, 50_000), 45_000);
check("context.meter-only", context.compactionReading({ contextReading: "meter" }, 9_000) ?? null, null);
for (const [name, compactInput, expected] of [
  ["reported-small", { contextTokens: 500, estimatedBytes: 40_000 }, false],
  ["estimated", { estimatedBytes: 40_000 }, true],
]) check("context.fold." + name, context.shouldCompact({ budget: 8_000, window: 10_000, ...compactInput }), expected);

const engine = { instanceId: "fixture", adapter: { capabilities: {} } };
for (const [name, model, rewound, expected] of [
  ["current", "one", false, 7_000],
  ["changed-model", "two", false, null],
  ["rewound", "one", true, null],
]) {
  const recorded = { lastContextModel: "fixture:one", rewound, usage: { context: 7_000 } };
  const actual = context.lastContextReading
    ? context.lastContextReading(engine, model, recorded) ?? null
    : "missing API";
  check("context.last-turn." + name, actual, expected);
}

const shape = new ReplayBuffer();
shape.push({ seq: 1, kind: "power", payload: null });
const shapeEntry = [...shape][0];
const wireKey = Object.hasOwn(shapeEntry, "json") ? "json" : "frame";
const clientKey = wireKey === "json" ? "clientJson" : "clientFrame";
const replay = new ReplayBuffer(3, 1_000);
for (const [seq, kind] of ["message", "screen", "power", "message"].entries()) {
  const json = JSON.stringify({ token: seq });
  replay.push({ seq: seq + 1, kind, [wireKey]: json, [clientKey]: json, payload: { token: seq } });
}
check("replay.window", [...replay].map(({ seq }) => seq), [2, 3, 4]);
check("replay.live-only", [...replay].slice(0, 2).map((entry) => [entry[wireKey], entry.payload]), [[null, null], [null, null]]);
check("replay.gap", [replay.covers(0, 4), replay.covers(1, 4)], [false, true]);

let benchmark = null;
if (existsSync("server/thread-lookup.ts")) {
  const { taskIn, taskInSnapshot, busyThreads, createThreadOwnerIndex } = await load("server/thread-lookup.ts");
  const lookup = taskInSnapshot ?? taskIn;
  const tasks = Array.from({ length: 10_000 }, (_, i) => ({ threadId: "t" + i, ordinal: i, busy: i % 10 === 0 }));
  check("threads.claimed-and-busy", busyThreads(tasks, new Set(["t1", "t10"]), () => true), 1_001);
  const ownerIndex = createThreadOwnerIndex();
  const bots = [{ id: "bot", tasks: [tasks[21]] }];
  const groups = [{ id: "room", tasks: [] }];
  const owners = () => {
    const result = [];
    ownerIndex.visit(bots, groups, "t21", (kind, id) => result.push([kind, id]));
    return result;
  };
  check("threads.initial-owners", owners(), [["bot", "bot"]]);
  groups[0].tasks.push(tasks[21]);
  check("threads.new-room-owner", owners(), [["bot", "bot"], ["group", "room"]]);
  const reordered = [...tasks.slice(0, 3)];
  taskIn(reordered, "t2");
  reordered[0] = { ...reordered[2], ordinal: -1 };
  check("threads.first-duplicate-after-edit", taskIn(reordered, "t2")?.ordinal, -1);

  const rounds = 50_000;
  function sample() {
    let checksum = 0;
    const start = performance.now();
    for (let i = 0; i < rounds; i++) checksum += lookup(tasks, "t" + ((17 * i) % tasks.length)).ordinal;
    const milliseconds = performance.now() - start;
    assert.equal(checksum, 249_975_000);
    return milliseconds;
  }
  sample();
  benchmark = { entryPoint: taskInSnapshot ? "taskInSnapshot" : "taskIn", datasetThreads: tasks.length, lookupsPerSample: rounds, warmupSamples: 1, wallTimeMs: Array.from({ length: 7 }, sample) };
} else {
  check("threads.module", "missing API", "available");
}
const frames = ["screen", "message", "message", "power"];
function replaySample() {
  const buffer = new ReplayBuffer();
  const start = performance.now();
  for (let i = 0; i < 50_000; i++) {
    const message = JSON.stringify({ ordinal: i, text: "x".repeat(192) });
    buffer.push({ seq: i + 1, kind: frames[i % 4], [wireKey]: message, [clientKey]: message, payload: { ordinal: i } });
  }
  assert.equal([...buffer].at(-1).seq, 50_000);
  return performance.now() - start;
}
replaySample();
const replayBenchmark = { framesPerSample: 50_000, messageChars: 192, warmupSamples: 1, wallTimeMs: Array.from({ length: 7 }, replaySample) };
console.log(JSON.stringify({ contracts, benchmark, replayBenchmark }));
