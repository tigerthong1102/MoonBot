import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";

const skill = "---\nname: pricing\ndescription: Pricing steps.\n---\n\n# Pricing\n\nOnly the local fixture has this onboarding note.\n";
const seed = {
  id: "sales-helper", release: "1.0.0", name: "Fixture sales helper", tagline: "Quotes prices.",
  summary: "Local package test.", category: "Sales", author: { name: "Fixture" }, license: "MIT",
  outcomes: ["Quotes."], setupMinutes: 2, requirements: { apps: [], capabilities: [] },
  team: { name: "Seed" },
  agents: [{ key: "helper", name: "Fixture sales helper", title: "Quotes", appearance: { color: "green" }, skills: ["pricing"] }],
  skills: { version: 1, entries: [{ name: "pricing", description: "Pricing steps.", instructions: skill }] },
};

export async function smokePackagedTemplate(port, evidence) {
  const origin = `http://127.0.0.1:${port}`;
  const stages = [];
  const report = { platform: process.platform, arch: process.arch, stages };
  const resultFile = join(evidence, "packaged-template.json");
  const checkpoint = data => writeFile(resultFile, JSON.stringify({ ...report, ...data }, null, 2) + "\n");

  async function stage(name, work) {
    const record = { name, startedAt: new Date().toISOString() };
    stages.push(record);
    await checkpoint({ status: "RUNNING" });
    const started = performance.now();
    console.log(`[template-smoke] ${name} started`);
    try {
      const value = await work();
      record.elapsedMs = Math.round(performance.now() - started);
      console.log(`[template-smoke] ${name} passed in ${record.elapsedMs}ms`);
      return value;
    } catch (error) {
      record.elapsedMs = Math.round(performance.now() - started);
      const message = `${name} failed after ${record.elapsedMs}ms: ${String(error)}`;
      await checkpoint({ status: "FAIL", error: message });
      throw new Error(message, { cause: error });
    }
  }

  async function request(method, route, status, body) {
    const response = await fetch(new URL(route, origin), {
      method, redirect: "error", headers: { origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.status, status, `${method} ${route} returned ${response.status}`);
    return response;
  }

  const { bots } = await stage("import team", async () => (await request("POST", "/api/teams/import", 201, { format: "openmaus.package", version: 2, package: seed })).json());
  assert.equal(bots.length, 1);
  await stage("enable skill", async () => (await request("PATCH", `/api/bots/${bots[0].id}/skills/pricing`, 200, { enabled: true })).json());
  const card = await stage("export template", async () => (await request("POST", "/api/share/export", 201, { botId: bots[0].id })).json());
  const route = `/api/share/${encodeURIComponent(card.id)}`;
  await stage("read template details", async () => {
    const { details } = await (await request("GET", route, 200)).json();
    assert.equal(details.name, seed.name);
    assert.deepEqual(details.skills.map(entry => entry.name), ["pricing"]);
  });
  const bytes = await stage("download ZIP", async () => {
    const download = await request("GET", `${route}/download`, 200);
    assert.equal(download.headers.get("content-type"), "application/zip");
    return new Uint8Array(await download.arrayBuffer());
  });
  const files = await stage("verify ZIP", async () => {
    const archive = new ZipReader(new Uint8ArrayReader(bytes));
    try {
      const entries = await archive.getEntries();
      const files = entries.map(entry => entry.filename).sort();
      assert.deepEqual(files, ["sales-helper/bot.md", "sales-helper/skills/pricing/SKILL.md"]);
      const text = async name => entries.find(entry => entry.filename === name).getData(new TextWriter(), { checkSignature: true });
      assert.equal(await text("sales-helper/skills/pricing/SKILL.md"), skill);
      assert.match(await text("sales-helper/bot.md"), /^name: Fixture sales helper$/m);
      return files;
    } finally {
      await archive.close();
    }
  });
  await checkpoint({
    status: "PASS", files,
    zipSha256: createHash("sha256").update(bytes).digest("hex"),
    skillSha256: createHash("sha256").update(skill).digest("hex"),
  });
}
