import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { readTailscaleStatus, cliPaths, listTailscalePeers, tailscaleInstall } from "./tailscale-check.mjs";

test("Windows discovery uses the configured local program drive even with no PATH", () => {
  const env = { ProgramW6432: "D:\\Apps", ProgramFiles: "relative", PATH: "" };
  const expected = "D:\\Apps\\Tailscale\\tailscale.exe";
  const paths = cliPaths("win32", env);
  assert.equal(paths[0], expected);
  assert.ok(paths.includes(path.win32.normalize("C:/Program Files/Tailscale/tailscale.exe")));
  assert.ok(!paths.includes("tailscale"));
  assert.equal(paths.some(path => path.includes("relative")), false);
  assert.equal(tailscaleInstall({ platform: "win32", env, exists: path => path === expected }), "cli");
});

test("discovery excludes the host, duplicates, other profiles and disconnected snapshots", async () => {
  const peer = (name, address) => ({ DNSName: name, TailscaleIPs: [address], Online: true });
  const Self = peer("here.work.ts.net", "100.67.1.1");
  const Peer = {
    self: Self,
    alias: peer("alias.work.ts.net", "100.67.1.1"),
    other: peer("server.home.ts.net", "100.67.1.2"),
    unrelated: peer("server.example.org", "100.67.1.3"),
    first: peer("host.work.ts.net", "100.67.1.4"),
    duplicate: peer("host.work.ts.net.", "100.67.1.5"),
  };
  for (const BackendState of ["Stopped", "NeedsLogin", "NeedsMachineAuth", "Running"]) {
    const stdout = JSON.stringify({ BackendState, Self, Peer });
    const result = await listTailscalePeers({ install: () => "cli", candidates: ["fixture"], run: async () => ({ stdout }) });
    assert.deepEqual(result.peers.map(p => p.dnsName), BackendState === "Running" ? ["host.work.ts.net"] : []);
  }
});

test("failed CLI diagnostics return only an actionable state", () => {
  assert.deepEqual(readTailscaleStatus("", "key expired for private-node"), { state: "signed-out" });
  assert.deepEqual(readTailscaleStatus("", "awaiting approval of private-node"), { state: "needs-approval" });
});
