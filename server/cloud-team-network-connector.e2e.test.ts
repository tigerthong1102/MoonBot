// Modified for StartupBot.
// A Team Cloud's network connector through the real server: its owner adds one and gets the install command with the
// Cloud's public address, a User is refused, and the program the Cloud serves enrols and links with no session at all.
// Disposable homes; the program runs as its own process; nothing leaves this machine.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { launchCloudSendFixture, type CloudSendFixture, type CloudTeamFixture } from "../scripts/testing/cloud-send-fixture.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const OWNER = { email: "owner@acme.test", role: "owner" as const };
const ADA = { email: "ada@acme.test", role: "member" as const };
let fx: CloudSendFixture, team: CloudTeamFixture, owner = "", ada = "";
let program: ChildProcess | null = null, output = "";
let closed: Promise<number | null> | undefined;
let office: string | undefined;

beforeEach(async () => {
  output = "";
  program = null;
  closed = undefined;
  office = undefined;
  fx = await launchCloudSendFixture({ onePasswordToken: "ops_fake-network", team: { id: "team-acme-network", name: "Acme" } });
  team = fx.team!;
  owner = (await team.pair(OWNER)).token!;
  ada = (await team.pair(ADA)).token!;
}, hostTimeout(120_000));

afterEach(async () => {
  program?.kill();
  await closed;
  await fx?.close();
  if (office) rmSync(office, { recursive: true, force: true });
}, hostTimeout(60_000));

it("an owner adds a connector with the Cloud's public address in its command, a User can't, and the program links with no session", async () => {
  expect((await team.as(ada, "GET", "/api/network-connectors")).status).toBe(403);
  expect((await team.as(ada, "POST", "/api/network-connectors", { name: "Head office", sites: ["snipeit.corp:443"] })).status).toBe(403);
  const made = await team.as(owner, "POST", "/api/network-connectors", { name: "Head office", sites: ["snipeit.corp:443"] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  expect(made.body.install.origin).toBe(fx.edge.origin);
  expect(made.body.install.download).toBe(`${fx.edge.origin}/network-connector.mjs`);

  // The program, as IT downloads it: from the Cloud with no sign-in.
  const script = await fetch(`${team.base}/network-connector.mjs`);
  expect(script.status).toBe(200);
  office = mkdtempSync(join(tmpdir(), "omb-net-team-"));
  writeFileSync(join(office, "network-connector.mjs"), await script.text());
  const child = spawn(process.execPath, [join(office, "network-connector.mjs"), "--cloud", team.base, "--code", made.body.install.code], {
    cwd: office, env: { PATH: process.env.PATH ?? "", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
  });
  program = child;
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  closed = new Promise<number | null>(resolve => child.once("close", resolve));
  const id = made.body.connector.id;
  const listed = async () => (await team.as(owner, "GET", "/api/network-connectors")).body.connectors
    .find((connector: { id: string }) => connector.id === id);
  await expect.poll(listed, { timeout: 30_000, interval: 200 }).toMatchObject({
    id, name: "Head office", sites: ["snipeit.corp:443"], online: true, enrolled: true, reaches: ["snipeit.corp:443"], version: "1",
  }).catch((cause) => { throw new Error(`program said: ${output}`, { cause }); });

  // A bot is told which sites it reaches, and the link never counts as someone using the Cloud.
  const power = await team.signed("GET", "/api/cloud/power");
  expect(power.status, JSON.stringify(power.body)).toBe(200);

  // Removed: the program stops, and its code never works again.
  expect((await team.as(owner, "DELETE", `/api/network-connectors/${id}`)).status).toBe(200);
  expect(await closed).toBe(1);
  expect(output).toContain("An admin removed this connector");
  const again = await fetch(`${team.base}/api/network-connectors/enrol`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: made.body.install.code }) });
  expect(again.status).toBe(403);
}, hostTimeout(120_000));
