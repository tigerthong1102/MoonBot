import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeTempDir } from "../../testing/cleanup.ts";
import { probeHermesAcp } from "./hermes.ts";

it("reads a configOptions-only Hermes picker across split UTF-8 chunks without treating settings or local bindings as models", async () => {
  const home = mkdtempSync(join(tmpdir(), "hermes-picker-"));
  try {
    const cli = join(home, "picker.ts");
    writeFileSync(cli, `#!/usr/bin/env node
import { createInterface } from "node:readline";
createInterface({input:process.stdin}).on("line", line => {
  const {id, method} = JSON.parse(line);
  if (method === "initialize") return console.log(JSON.stringify({ id, result: { protocolVersion: 1, agentInfo: { version: "1.1.1" } } }));
  const result = { sessionId: "fixture", configOptions: [
    { id: "reasoning_effort", type: "select", options: [{value:"high"}] },
    { id: "model", type: "select", options: [
      {value:"acme:small", name:"Đối soát"}, {value:"acme:small"}, {value:"acme:large"},
      null, {value:"omlx::local"}, {value:"default"}, {value:42}
    ] }
  ] };
  const bytes = Buffer.from(JSON.stringify({id, result}) + "\\n");
  const split = bytes.indexOf("Đ") + 1;
  process.stdout.write(bytes.subarray(0, split));
  setTimeout(() => process.stdout.write(bytes.subarray(split)), 20);
});`, { mode: 0o755 });
    const result = await probeHermesAcp(cli, { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home });
    expect(result.compatibility).toMatchObject({ stage: "ready", version: "1.1.1" });
    expect(result.models).toEqual([
      { id: "acme:small", label: "Đối soát", custom: true },
      { id: "acme:large", label: "acme:large", custom: true },
    ]);
  } finally { await removeTempDir(home); }
});
