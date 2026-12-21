import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import topics from "../../shared/discovery-topics.json" with { type: "json" };

const pitch = {
  walkthrough: (topic) => ["Blog", "Show one complete " + topic + " workflow, including how to undo it"],
  experiment: (topic) => [
    "Blog",
    "Compare two approaches to " + topic + " with reproducible inputs and measured results",
  ],
  explainer: (topic) => [
    "News",
    "Check original announcements for a recent " + topic + " change and explain who can use it",
  ],
};
const metric = (value) => (Number.isSafeInteger(value) && value >= 10 ? value : null);
export function briefing(results) {
  const ideas = [];
  for (const row of results) {
    if (
      typeof row.topic !== "string" ||
      !Object.hasOwn(topics, row.topic) ||
      typeof row.pitch !== "string" ||
      !Object.hasOwn(pitch, row.pitch)
    )
      continue;
    const [opens, visits, repeat] = [row.opens, row.visits, row.repeat_days].map(metric);
    if (!opens && !visits && !repeat) continue;
    const name = topics[row.topic][0];
    const [desk, suggestion] = pitch[row.pitch](name);
    ideas.push({ name, opens, visits, repeat, desk, suggestion });
  }
  return ideas.sort((a, b) => b.repeat - a.repeat || b.opens - a.opens || b.visits - a.visits);
}
export function dashboard(ideas) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>StartupBot · Editorial brief</title>
<style>body{font:16px/1.5 system-ui;color:#18213c;max-width:68rem;margin:4% auto;padding:1rem}section{overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:.75em;border-bottom:1px solid #dfe3f2;text-align:start}b{color:#414eca}small{color:#54617e}</style>
<b>StartupBot · Editorial brief</b><h1>What readers are exploring</h1>
<p>Last 30 days · consenting accounts only · one account per topic and column</p>
<section><table><thead><tr><th>Topic</th><th>Opened articles</th><th>Visited settings</th><th>Active on multiple days</th><th>Reporting idea</th></tr></thead>
<tbody>${ideas.map((i) => `<tr><th>${i.name}</th><td>${i.opens ?? "—"}</td><td>${i.visits ?? "—"}</td><td>${i.repeat ?? "—"}</td><td><b>${i.desk}</b> · ${i.suggestion}</td></tr>`).join("")}</tbody></table></section>
<p>${ideas.length ? "" : "No activity meets the reporting threshold yet."}</p>
<small>Counts below 10 are hidden. Opening a link does not establish that someone read an article. A settings visit does not establish task completion. Confirm reader needs and verify sources before publishing.</small></html>`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination) throw Error("Expected --remote or a local JSON array, then a private output directory");
  const rows =
    source === "--remote"
      ? JSON.parse(
          execFileSync(
            fileURLToPath(new URL("../../cloudflare/control-plane/node_modules/.bin/wrangler", import.meta.url)),
            [
              "d1",
              "execute",
              "startupbot-accounts",
              "--config",
              fileURLToPath(new URL("../../cloudflare/startupbot-accounts/wrangler.json", import.meta.url)),
              "--remote",
              "--json",
              "--command",
              "SELECT topic, opens, visits, repeat_days, pitch FROM discovery_brief WHERE updated_at > unixepoch()-172800",
            ],
            { encoding: "utf8" },
          ),
        )[0].results
      : JSON.parse(readFileSync(source, "utf8"));
  const ideas = briefing(rows);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  writeFileSync(resolve(destination, "brief.json"), JSON.stringify(ideas, null, 2) + "\n", { mode: 0o600 });
  writeFileSync(resolve(destination, "index.html"), dashboard(ideas), { mode: 0o600 });
}
