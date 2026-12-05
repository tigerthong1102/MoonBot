// Operator-only fixture. Requires a local Linux Docker daemon with cgroup v2 and
// a preloaded Node 24 image. No gateway process or mobile client controls Docker.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildZip } from "../../server/testing/zip-fixture.ts";

import { setTimeout as delay } from "node:timers/promises";

const image = "node@sha256:8fa96264f302f58bbb13aa7339c541547b56975766ce956c875da149452a3e40";
const ownerKey = "ai.startupbot.xlsx-fixture";
const env = {...process.env};
for (const key of ["DOCKER_CONTEXT","DOCKER_HOST","DOCKER_TLS","DOCKER_TLS_VERIFY","DOCKER_CERT_PATH","DOCKER_API_VERSION"]) delete env[key];

function cli(args, options = {}) {
  return spawnSync("docker", args, {env, encoding:"utf8", timeout:10_000, maxBuffer:128 * 1024, ...options});
}
function output(result, purpose) {
  assert.equal(result.status, 0, purpose);
  return result.stdout.trim();
}
function endpoint() {
  let host = process.env.DOCKER_HOST;
  if (process.env.DOCKER_CONTEXT || !host) {
    const context = process.env.DOCKER_CONTEXT || output(cli(["context","show"]), "Cannot inspect local Docker context");
    assert.match(context, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
    host = output(cli(["context","inspect","--format","{{.Endpoints.docker.Host}}",context]), "Cannot resolve Docker endpoint");
  }
  assert.match(host, /^unix:\/\/\/[^?#]+$/, "This fixture requires a local Unix Docker socket");
  const socket = realpathSync(host.slice(7));
  const paths = ["/var/run/docker.sock", join(homedir(),".docker/run/docker.sock"), `/run/user/${process.getuid()}/docker.sock`];
  assert.ok(paths.some(path => { try { return realpathSync(path) === socket; } catch { return false; } }) &&
    statSync(socket).isSocket(), "Unsupported local Docker socket");
  return "unix://" + socket;
}
const host = endpoint();
const dir = mkdtempSync(join(tmpdir(), "xlsx-worker-fixture-"));
const bundle = join(dir, "worker.mjs");
// After resolving the local socket, never consult the operator's registry
// auth, proxy settings or custom headers when creating/attaching containers.
const cliEnv = {PATH:process.env.PATH, HOME:homedir(), DOCKER_CONFIG:join(dir, "docker-config")};
const allowedContainerEnv = new Set([
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "NODE_VERSION=24.22.2", "YARN_VERSION=1.22.22",
]);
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

function docker(args, options) { return cli(["--host",host,...args], {env:cliEnv, ...options}); }
function inspect(id) {
  const [container] = JSON.parse(output(docker(["container","inspect",id]), "Could not inspect fixture container"));
  return container;
}
function listed(filters) {
  const ids = output(docker(["container","ls","-aq","--no-trunc",...filters.flatMap(f => ["--filter",f])]),
    "Cannot query fixture ownership; Docker daemon state is unconfirmed");
  return ids ? ids.split("\n") : [];
}
function owned(id, token, name) {
  assert.match(id, /^[0-9a-f]{64}$/);
  const c = inspect(id);
  assert.ok(c.Id === id && c.Name === "/" + name && c.Config.Labels?.[ownerKey] === token,
    "Container ownership could not be confirmed");
  return c;
}
function checkProfile(c) {
  const h = c.HostConfig;
  assert.equal(h.NetworkMode,"none");
  assert.equal(h.ReadonlyRootfs,true);
  assert.equal(h.Privileged,false);
  assert.deepEqual(h.CapDrop,["ALL"]);
  assert.ok(!h.CapAdd?.length && !h.Devices?.length && !h.VolumesFrom?.length);
  assert.ok(h.SecurityOpt.includes("no-new-privileges"));
  assert.equal(h.LogConfig.Type,"none");
  assert.deepEqual([h.Memory,h.MemorySwap,h.NanoCpus,h.PidsLimit],[201326592,201326592,500000000,32]);
  assert.ok(h.Ulimits.some(x => x.Name === "core" && x.Hard === 0 && x.Soft === 0));
  // Do not stringify or diff unexpected variables: their values may be secrets.
  const actual = c.Config.Env;
  assert.ok(Array.isArray(actual) && actual.length === allowedContainerEnv.size &&
    [...allowedContainerEnv].every(variable => actual.includes(variable)), "Unexpected container environment");
  assert.equal(c.Config.User,"65534:65534");
  assert.deepEqual(c.Config.Entrypoint,["/usr/local/bin/node"]);
  assert.equal(c.Config.Image,image);
  assert.equal(c.Mounts.length,1);
  const m = c.Mounts[0];
  assert.equal(m.Type,"bind");
  assert.equal(m.Destination,"/worker.mjs");
  assert.equal(m.RW,false);
  assert.ok([bundle,realpathSync(bundle)].some(p => m.Source === p || m.Source === "/host_mnt" + p), "Unexpected mounted source");
}
async function container(command, execute) {
  const token = randomUUID(), name = "xlsx-fixture-" + token;
  let id;
  try {
    const created = docker(["create","-i","--name",name,"--label",ownerKey+"="+token,
      "--entrypoint=/usr/local/bin/node",...profile,image,...command]);
    if (created.status !== 0 || !/^[0-9a-f]{64}$/.test(created.stdout.trim())) {
      // A timed-out create can have succeeded at the daemon. Only recover an
      // instance whose unique label AND exact name the daemon confirms.
      for (let attempt=0; attempt<4; attempt++) {
        const ids = listed(["label="+ownerKey+"="+token,"name=^/"+name+"$"]);
        if (ids.length === 1) { owned(ids[0],token,name); id = ids[0]; break; }
        assert.equal(ids.length,0,"Ambiguous fixture ownership");
        await delay(250);
      }
      throw new Error("Create failed; if the daemon completes late, inspect fixture label "+ownerKey+"="+token);
    }
    id = created.stdout.trim();
    checkProfile(owned(id,token,name));
    return await execute(id);
  } finally {
    if (id && listed(["id="+id]).includes(id)) {
      owned(id,token,name);
      output(docker(["rm","-f",id]),"Could not remove owned fixture "+id);
      assert.deepEqual(listed(["id="+id]),[], "Owned fixture still exists");
    }
  }
}
async function expireActiveParser(id) {
  const child = spawn("docker",["--host",host,"start","-ai",id],{env:cliEnv,stdio:["pipe","pipe","ignore"]});
  const exited = new Promise(resolve => { child.once("error",resolve); child.once("close",resolve); });
  try {
    const ready = new Promise((resolve,reject) => {
      let data = "";
      child.stdout.on("data", chunk => {
        data += chunk.toString();
        if (data === "waiting-for-eof\n") resolve();
        else if (data.length > 64) reject(new Error("Unexpected worker handshake"));
      });
      child.once("error",reject);
      child.once("close",() => reject(new Error("Parser exited before handshake")));
      child.stdin.on("error",reject);
    });
    child.stdin.write(input);
    const stopTimer = new AbortController();
    try {
      await Promise.race([ready, delay(8000, null, {signal:stopTimer.signal}).then(() => { throw new Error("Worker handshake timed out"); })]);
    } finally { stopTimer.abort(); }
    assert.equal(inspect(id).State.Running,true);
    await delay(1000);
    assert.equal(inspect(id).State.Running,true,"Parser exited before the measured deadline");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

try {
  mkdirSync(cliEnv.DOCKER_CONFIG,{mode:0o700});
  const entry = fileURLToPath(new URL("../../server/reconciliation-document.worker.ts", import.meta.url));
  const built = await build({entryPoints:[entry], platform:"node", target:"node24", format:"esm", bundle:true, write:false});
  writeFileSync(bundle, built.outputFiles[0].contents, {mode:0o644});
  const report = JSON.parse(await container(["-e", `
    const fs = require('node:fs');
    const get = f => fs.readFileSync('/sys/fs/cgroup/'+f,'utf8').trim();
    const result = require('node:child_process').spawnSync(process.execPath, ['--max-old-space-size=96','/worker.mjs','xlsx-cell'], {stdio:[0,'pipe','pipe'], encoding:'utf8'});
    if (result.status !== 0) process.exit(1);
    const status = fs.readFileSync('/proc/self/status','utf8');
    console.log(JSON.stringify({value:JSON.parse(result.stdout),uid:process.getuid(), noPrivileges:/NoNewPrivs:\\s+1/.test(status), noCaps:/CapEff:\\s+0+\\n/.test(status), dockerSocket:fs.existsSync('/var/run/docker.sock'), memory:get('memory.max'), swap:get('memory.swap.max'), cpu:get('cpu.max'), pids:get('pids.max'), peak:get('memory.peak')}));
  `], id => output(docker(["start","-ai",id],{input}), "Worker fixture failed")));
  assert.deepEqual(report.value, {workbookSha256:createHash("sha256").update(workbook).digest("hex"), sheet:"Fixture", address:"B2", kind:"number", value:"-0012.50"});
  assert.deepEqual([report.uid, report.noPrivileges, report.noCaps, report.dockerSocket], [65534, true, true, false]);
  assert.deepEqual([report.memory, report.swap, report.cpu, report.pids], ["201326592", "0", "50000 100000", "32"]);
  await container(["--input-type=module","-e",`
    const iterate = process.stdin[Symbol.asyncIterator].bind(process.stdin);
    process.stdin[Symbol.asyncIterator] = async function* () {
      for await (const chunk of iterate()) {
        yield chunk;
        process.stdout.write('waiting-for-eof\\n');
      }
    };
    await import('/worker.mjs');
  `,"worker","xlsx-cell"], expireActiveParser);
  console.log(JSON.stringify({fixture:"offline-workbook-isolation", exactValue:true, deadlineCleanup:true,
    cgroupMemoryBytes:Number(report.memory), cgroupPeakBytes:Number(report.peak), swapBytes:Number(report.swap), pids:Number(report.pids)}));
} finally {
  rmSync(dir, {recursive:true, force:true});
}
