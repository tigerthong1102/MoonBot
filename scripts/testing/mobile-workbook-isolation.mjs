// Operator-only fixture. Requires a local Linux Docker daemon with cgroup v2 and
// a preloaded Node 24 image. No gateway process or mobile client controls Docker.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildZip } from "../../server/testing/zip-fixture.ts";

const image = process.env.XLSX_FIXTURE_NODE_IMAGE || "node:24.22.2-bookworm";
const dir = mkdtempSync(join(tmpdir(), "xlsx-worker-fixture-"));
const bundle = join(dir, "worker.mjs");
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const content = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
const workbook = buildZip([
  { name:"[Content_Types].xml", data:`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${content}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet7.xml" ContentType="${content}worksheet+xml"/></Types>` },
  { name:"_rels/.rels", data:`<Relationships xmlns="${rels}"><Relationship Id="r1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
  { name:"xl/workbook.xml", data:`<workbook xmlns="${ss}" xmlns:r="${office}"><sheets><sheet name="Fixture" sheetId="7" r:id="r7"/></sheets></workbook>` },
  { name:"xl/_rels/workbook.xml.rels", data:`<Relationships xmlns="${rels}"><Relationship Id="r7" Type="${office}/worksheet" Target="worksheets/sheet7.xml"/></Relationships>` },
  { name:"xl/worksheets/sheet7.xml", data:`<worksheet xmlns="${ss}"><sheetData><row r="2"><c r="B2" t="n"><v>-0012.50</v></c></row></sheetData></worksheet>` },
]);
const header = Buffer.from(JSON.stringify({sheet:"Fixture", address:"B2"}));
const length = Buffer.alloc(2);
length.writeUInt16BE(header.length);
const input = Buffer.concat([length, header, workbook]);
const profile = ["--pull=never", "--network=none", "--read-only", "--user=65534:65534", "--cap-drop=ALL",
  "--security-opt=no-new-privileges", "--memory=192m", "--memory-swap=192m", "--cpus=0.5",
  "--pids-limit=32", "--ulimit=core=0:0", "--log-driver=none", "--mount", `type=bind,source=${bundle},target=/worker.mjs,readonly`];

function docker(args, options) {
  return spawnSync("docker", args, {encoding:"utf8", timeout:10_000, maxBuffer:16 * 1024, ...options});
}

function run(command, {input, timeout = 8000, expectTimeout = false} = {}) {
  const name = "xlsx-fixture-" + randomUUID();
  const created = docker(["create", "-i", "--name", name, ...profile, image, ...command]);
  assert.equal(created.status, 0, "Could not create fixture container. Check the local image and Docker daemon.");
  try {
    const result = docker(["start", "-ai", name], {input, timeout, killSignal:"SIGKILL"});
    if (expectTimeout) assert.equal(result.error?.code, "ETIMEDOUT");
    else assert.equal(result.status, 0, "Sandbox fixture failed");
    return result.stdout;
  } finally {
    // Killing only the Docker client would leave a blocked parser running.
    assert.equal(docker(["rm", "-f", name]).status, 0, "Could not remove fixture container");
    assert.equal(docker(["inspect", name]).status, 1, "Fixture container still exists");
  }
}

try {
  const entry = fileURLToPath(new URL("../../server/reconciliation-document.worker.ts", import.meta.url));
  const output = await build({entryPoints:[entry], platform:"node", target:"node24", format:"esm", bundle:true, write:false});
  writeFileSync(bundle, output.outputFiles[0].contents, {mode:0o644});
  const report = JSON.parse(run(["node", "-e", `
    const fs = require('node:fs');
    const get = f => fs.readFileSync('/sys/fs/cgroup/'+f,'utf8').trim();
    const result = require('node:child_process').spawnSync(process.execPath, ['--max-old-space-size=96','/worker.mjs','xlsx-cell'], {stdio:[0,'pipe','pipe'], encoding:'utf8'});
    if (result.status !== 0) process.exit(1);
    const status = fs.readFileSync('/proc/self/status','utf8');
    console.log(JSON.stringify({value:JSON.parse(result.stdout),uid:process.getuid(), noPrivileges:/NoNewPrivs:\\s+1/.test(status), noCaps:/CapEff:\\s+0+\\n/.test(status), dockerSocket:fs.existsSync('/var/run/docker.sock'), memory:get('memory.max'), swap:get('memory.swap.max'), cpu:get('cpu.max'), pids:get('pids.max'), peak:get('memory.peak')}));
  `], {input}));
  assert.deepEqual(report.value, {workbookSha256:createHash("sha256").update(workbook).digest("hex"), sheet:"Fixture", address:"B2", kind:"number", value:"-0012.50"});
  assert.deepEqual([report.uid, report.noPrivileges, report.noCaps, report.dockerSocket], [65534, true, true, false]);
  assert.deepEqual([report.memory, report.swap, report.cpu, report.pids], ["201326592", "0", "50000 100000", "32"]);
  run(["node", "-e", "process.stdin.resume(); setInterval(() => {}, 1000)"], {timeout:1000, expectTimeout:true});
  console.log(JSON.stringify({fixture:"offline-workbook-isolation", exactValue:true, deadlineCleanup:true,
    cgroupMemoryBytes:Number(report.memory), cgroupPeakBytes:Number(report.peak), swapBytes:Number(report.swap), pids:Number(report.pids)}));
} finally {
  rmSync(dir, {recursive:true, force:true});
}
