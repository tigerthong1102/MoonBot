// Invoked by application-smoke.mjs <candidate> <report> --phases.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync, unlinkSync, symlinkSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { loadavg } from "node:os";

const elapsed = start => Math.round((performance.now() - start) * 10) / 10;
const reply = "Synthetic streaming response.";
const long = reply.repeat(18);

async function trial(root, script, pair, side, immediate) {
  const { launchVerificationServer } = await import(pathToFileURL(join(root, "scripts/control-omb.ts")));
  const { openSse } = await import(pathToFileURL(join(root, "server/testing/sse.ts")));
  const start = performance.now();
  const server = await launchVerificationServer(immediate ? {} : { FAKE_STREAM_SCRIPT: script, FAKE_STREAM_CADENCE: "8:15" });
  const data = { pair, side, startupMs: elapsed(start), turns: [] };
  const url = server.info.url;
  const request = (path, body) => fetch(url + path, {
    method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    headers: { origin: url, "content-type": "application/json" }, signal: AbortSignal.timeout(10000),
  });
  let events;
  try {
    const created = await request("/api/bots", { modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
    assert.equal(created.status, 201);
    const { bot } = await created.json();
    events = await openSse(url + "/api/events");
    const known = new Set();
    for (const kind of (immediate ? ["first", "repeat", "repeat"] : ["first", "repeat", "repeat", "cancel"])) {
      const expected = immediate ? "hello from fake claude" : kind === "cancel" ? long : reply;
      const rangeStart = Number(process.hrtime.bigint() / 1000n);
      const sent = performance.now();
      const delta = events.until(f => f.kind === "runtime" && f.event.threadId === bot.threadId &&
        !known.has(f.event.turnId) && f.event.type === "content.delta" && f.event.streamKind === "assistant_text" && f.event.delta)
        .then(f => ({ event: f.event, ms: elapsed(sent) }));
      const ack = await request("/api/bots/" + bot.id + "/messages", { text: kind === "cancel" ? "Long fixture QA" : "Short fixture QA" });
      assert.equal(ack.status, 202);
      const first = await delta;
      assert(expected.startsWith(first.event.delta));
      const rangeEnd = Number(process.hrtime.bigint() / 1000n);
      known.add(first.event.turnId);
      const row = { kind, firstTextSseMs: first.ms };
      const end = events.until(f => f.kind === "runtime" && f.event.turnId === first.event.turnId && f.event.type === "turn.completed")
        .then(f => ({ ms: elapsed(sent), event: f.event }));
      if (kind === "cancel") {
        const interrupted = await request("/api/bots/" + bot.id + "/interrupt", {});
        assert.equal(interrupted.status, 200);
      }
      const done = await end;
      row.completedSseMs = done.ms;
      row.stopReason = done.event.stopReason ?? null;
      if (kind === "cancel") assert.equal(done.event.ok, false);
      else assert.equal(done.event.ok, true);
      let current;
      for (let i = 0; i < 500; i++) {
        const list = await request("/api/bots");
        assert.equal(list.status, 200);
        current = (await list.json()).bots.find(b => b.id === bot.id);
        if (!current.busy) break;
        await delay(10);
      }
      assert.equal(current.busy, false);
      assert(!current.messages.some(m => m.role === "bot" && m.text === long));
      if (kind !== "cancel") assert.equal(current.messages.filter(m => m.role === "bot" && m.text === expected).length, data.turns.length + 1);
      row.idleReadMs = elapsed(sent);
      if (kind === "cancel") {
        // Let the entire remaining script elapse and verify the interrupted reply never reappears.
        await delay(Math.ceil(long.length / 8) * 15 + 100);
        const checked = await request("/api/bots");
        const stored = (await checked.json()).bots.find(b => b.id === bot.id);
        assert.equal(stored.busy, false);
        assert(!stored.messages.some(m => m.role === "bot" && m.text === long));
        row.lateFullReply = false;
      }
      if (process.argv[4] === "--cpu") row.window = [rangeStart, rangeEnd];
      row.id = first.event.turnId;
      data.turns.push(row);
    }
    events.close();
    const exited = once(server.child, "exit");
    server.child.kill("SIGTERM");
    await exited;
    const { ring } = JSON.parse(readFileSync(join(server.info.dataDir, "perf-timings.json")));
    for (const row of data.turns) {
      const trace = ring.find(t => t.turnId === row.id);
      assert(trace, "Missing per-turn timing after server shutdown");
      delete row.id;
      row.trace = { ms: trace.ms, start: trace.start, setup: trace.setup, retries: trace.retries, stop: trace.stop };
    }
    if (process.argv[4] === "--cpu") {
      const path = join(root, readdirSync(root).find(s => s.endsWith(".cpuprofile")));
      const profile = JSON.parse(readFileSync(path));
      const nodes = new Map(profile.nodes.map(n => [n.id, n]));
      const parents = new Map(profile.nodes.flatMap(n => (n.children ?? []).map(id => [id, n.id])));
      for (const row of data.turns) {
        let at = profile.startTime;
        const counts = {};
        for (let i = 0; i < profile.samples.length; i++) {
          at += profile.timeDeltas[i];
          if (at < row.window[0] || at > row.window[1]) continue;
          let id = profile.samples[i];
          let label = "(runtime)";
          while (id) {
            const frame = nodes.get(id).callFrame;
            const match = frame.url.match(/\/(server|shared)\/(.+)$/);
            if (match) { label = match[1] + "/" + match[2] + " " + frame.functionName; break; }
            if (frame.functionName === "(idle)") label = "(idle)";
            id = parents.get(id);
          }
          counts[label] = (counts[label] ?? 0) + 1;
        }
        assert(Object.keys(counts).length > 1, "CPU clock range missed samples");
        row.hot = Object.fromEntries(Object.entries(counts).sort((a,b) => b[1]-a[1]).slice(0,15));
        delete row.window;
      }
      rmSync(path);
    }
    return data;
  } finally { events?.close(); await server.close(); }
}

export async function measurePhases({ roots, workspace, report, destination }) {
  // Use one executable and dependency tree even where a revision changed the fake's CLI implementation.
  const fake = "server/testing/fake-claude-cli.ts";
  const referenceCli = join(roots.reference, fake);
  unlinkSync(join(roots.candidate, fake));
  symlinkSync(referenceCli, join(roots.candidate, fake));
  const script = join(workspace, "stream.json");
  writeFileSync(script, JSON.stringify({ "Short fixture QA": [{ say: reply }], "Long fixture QA": [{ say: long }] }));
  const profile = process.argv[4] === "--cpu";
  const immediate = profile || process.argv[4] === "--immediate";
  if (profile) {
    for (const root of Object.values(roots)) {
      const path = join(root, "scripts/control-omb.ts");
      const original = readFileSync(path, "utf8");
      const changed = original.replace('    "--experimental-strip-types",', '    "--cpu-prof", "--cpu-prof-dir=" + ROOT, "--experimental-strip-types",');
      assert.notEqual(changed, original);
      writeFileSync(path, changed);
    }
  }
  delete report.ui;
  report.conditions = "Eight fresh server homes per side, alternating the first side of each pair. Each server accepts one first chat, two subsequent chats on the same thread and an interrupted long response. Script emits 8 characters every 15 ms. Wall clock records first assistant text SSE, turn completion SSE and subsequent idle API read. Application traces use existing server perf-timings.json. Shared host, common candidate packages, fresh data, uncontrolled filesystem cache. No real inference or screen rendering.";
  if (immediate) report.conditions = "Eight alternating paired fresh server homes, common source fake executable and packages. One first turn and two subsequent turns on each thread using the original default fake reply and fixture tool events. Times represent application SSE and idle HTTP read in a synthetic workload. Filesystem cache and background load uncontrolled.";
  report.providerSha256 = createHash("sha256").update(readFileSync(referenceCli)).digest("hex");
  if (profile) report.conditions = "Four alternating fresh paired servers using the immediate-response case. Node CPU sampling is enabled in the temporary server launcher, with the top 15 nearest project callers retained for each send-to-first-SSE interval. Sample counts are diagnostic, and timing results are profiled.";
  report.complete = false;
  for (let pair = 1; pair <= (profile ? 4 : 8); pair++) {
    for (const side of pair % 2 ? ["reference", "candidate"] : ["candidate", "reference"]) {
      report.samples.push(await trial(roots[side], script, pair, side, immediate));
      writeFileSync(destination + ".partial", JSON.stringify(report));
    }
  }
  report.complete = true;
  report.host.loadEnd = loadavg();
  writeFileSync(destination, JSON.stringify(report, null, 2) + "\n");
  rmSync(destination + ".partial", { force: true });
}
