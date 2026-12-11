import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

// ps covers the server PID only. Short-lived children and between-sample peaks are excluded.
function processSample(pid) {
  const [rss, time] = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" }).trim().split(/\s+/);
  const cpu = time.split(":").reduce((total, field) => total * 60 + Number(field), 0);
  assert(Number.isFinite(cpu) && Number(rss) > 0);
  return { rssKiB: Number(rss), cpuSeconds: cpu };
}

export async function measureResources({ roots, report, destination }) {
  const trials = [];
  for (const side of ["reference", "candidate", "candidate", "reference", "reference", "candidate"]) {
    const { launchVerificationServer } = await import(pathToFileURL(join(roots[side], "scripts/control-omb.ts")));
    const server = await launchVerificationServer({});
    try {
      const { url, pid } = server.info;
      assert.equal(new URL(url).hostname, "127.0.0.1");
      async function api(path, body) {
        const response = await fetch(url + path, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(15000),
          headers: { origin: url, "content-type": "application/json" }, body: body && JSON.stringify(body) });
        const result = await response.json();
        assert(response.ok, path + " " + response.status + " " + JSON.stringify(result.error));
        return result;
      }
      const ready = processSample(pid);
      await delay(1000);
      const idle = processSample(pid);
      const { bot } = await api("/api/bots", { name: "Reference", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
      const createMs = [], listMs = [];
      const expected = new Set();
      for (let i = 0; i < 16; i++) {
        const start = performance.now();
        const { routine } = await api("/api/routines", { name: "Reference " + i, botId: bot.id, prompt: "Report the fixture state.",
          schedule: { type: "interval", everyMinutes: 1440, anchorAt: Date.now() + 86400000 } });
        createMs.push(performance.now() - start);
        expected.add(routine.id);
      }
      assert.equal(expected.size, 16);
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        const listing = await api("/api/routines");
        listMs.push(performance.now() - start);
        const ids = new Set(listing.routines.map(r => r.id));
        assert([...expected].every(id => ids.has(id)));
        assert.equal(listing.runs.length, 0);
      }
      trials.push({ side, ready, idle, after: processSample(pid), createMs, listMs });
    } finally { await server.close(); }
  }
  const { reference, candidate, host, versions, referenceAdapter } = report;
  writeFileSync(destination, JSON.stringify({ reference, candidate, host, versions, referenceAdapter, trials,
    scope: "Three interleaved pairs of fresh source servers. One idle second, 16 future routines created via HTTP, 20 reads of the resulting list. No inference. Server RSS and cumulative CPU sampled at readiness, after idle and after the last list." }, null, 2) + "\n");
}
