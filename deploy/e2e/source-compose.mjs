import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

function config(file, example) {
  const stdout = execFileSync("docker", ["compose", "-f", file, "--env-file", example, "config", "--format", "json"], {
    encoding: "utf8", env: { HOME: process.env.HOME, PATH: process.env.PATH },
  });
  return JSON.parse(stdout).services;
}

for (const example of ["/dev/null", ".env.example"]) {
  test("local Compose builds the StartupBot server and exposes only loopback with " + example, () => {
    const { omb, caddy } = config("compose.yaml", example);
    assert.equal(omb.build.context, resolve("."));
    assert.equal(omb.build.target, "server");
    assert.equal(omb.build.args.ENGINES, "");
    assert.equal(omb.pull_policy, "never");
    assert.equal(omb.image, "startupbot-local:latest");
    assert.equal(omb.ports, undefined);
    assert.ok(!omb.privileged);
    assert.deepEqual(caddy.ports.map(port => port.host_ip), ["127.0.0.1"]);
    assert.ok(omb.volumes.some(volume => volume.target === "/data" && volume.type === "volume"));
    for (const service of [omb, caddy]) assert.doesNotMatch(JSON.stringify(service), /docker\.sock|milind-soni|@anthropic-ai|@cursor\/sdk/);
  });
}

test("domain deployment example names a local build and keeps the agent off public ports", () => {
  const { omb } = config("deploy/docker-compose.yml", "deploy/.env.example");
  assert.equal(omb.image, "startupbot-server:local");
  assert.equal(omb.build.context, resolve("."));
  assert.equal(omb.build.args.ENGINES, "");
  assert.equal(omb.ports, undefined);
  assert.ok(!omb.privileged);
});
