// Modified for StartupBot.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createProxyHandler } from "../companion/src/proxy.ts";
import { launchVerificationServer } from "../scripts/control-omb.ts";

/** Fixture-only fingerprint; don't follow links (the app normally creates them). */
function fingerprint(path: string): unknown {
  if (!existsSync(path)) return null;
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return ["link", readlinkSync(path), stat.mtimeMs];
  if (stat.isDirectory()) return ["dir", stat.mtimeMs, readdirSync(path).sort().map(name => [name, fingerprint(join(path, name))])];
  if (stat.isFile()) return ["file", stat.mtimeMs, createHash("sha256").update(readFileSync(path)).digest("hex")];
  return "other";
}

it("reads only selected bot safe managed names/status through real paired proxy; no sync or legacy migration", async () => {
  const ownerToken = randomBytes(32).toString("base64url"), companionToken = randomBytes(32).toString("base64url"),
    deviceToken = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({ OMB_TEST_DESKTOP_OWNER_TOKEN: ownerToken,
    OMB_TEST_COMPANION_OWNER_TOKEN: companionToken, OMB_DEV_TRUST_LOCAL_BROWSER: "0", FAKE_CLAUDE_TOOL_CALLS: "[]" });
  const proxy = createServer(createProxyHandler({
    harnessPort: Number(new URL(fixture.info.url).port), mutationToken: () => companionToken,
    authenticate: token => token === deviceToken ? { id: "fixture-phone", cloudDesktopAccess: false, browserControlAccess: false } : null,
    redeem: () => ({ error: "fixture only", code: "pairing_code_wrong" }), serverName: () => "Skills fixture",
  }));
  const scratch = mkdtempSync(join(tmpdir(), "native-skill-project-fixture-"));
  try {
    await new Promise<void>((done, fail) => { proxy.once("error", fail); proxy.listen(0, "127.0.0.1", done); });
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("fixture sidecar did not bind");
    const sidecar = "http://127.0.0.1:" + address.port;
    const owner = { "x-openmausbot-desktop-owner": ownerToken };
    const phone = { authorization: "Bearer " + deviceToken };
    const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = owner, viaProxy = false) => {
      const res = await fetch((viaProxy ? sidecar : fixture.info.url) + path, { method,
        headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: await res.json() as any, headers: res.headers };
    };
    const one = (await api("POST", "/api/bots", { name: "Skills fixture one" })).body.bot;
    const two = (await api("POST", "/api/bots", { name: "Skills fixture two" })).body.bot;
    const three = (await api("POST", "/api/bots", { name: "Legacy fixture" })).body.bot;
    const marker = "PRIVATE_FIXTURE_ONLY";
    const install = (id: string, name: string, enabled: boolean) => api("POST", `/api/bots/${id}/skill-template`, {
      name, enabled, description: marker, source: "/private/fixture/ONLY-TEST",
      text: `---\nname: ${name}\ndescription: ${marker}\n---\n\n# Fixture\n\n${marker} fake instructions only.\n`,
    });
    expect((await install(one.id, "enabled-report", true)).status).toBe(201);
    expect((await install(one.id, "disabled-report", false)).status).toBe(201);
    expect((await install(two.id, "other-skill", false)).status).toBe(201);
    const projectDir = join(scratch, ".agents", "skills", "project-fixture-only");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, "SKILL.md"), "---\nname: project-fixture-only\ndescription: PRIVATE_PROJECT_FIXTURE_ONLY\n---\n\n# Fixture only\n");
    const task = await api("POST", `/api/bots/${one.id}/tasks`, { title: "Project fixture", cwd: scratch });
    expect(task.status).toBe(201);
    const desktopProject = await api("GET", `/api/bots/${one.id}/skills?threadId=${task.body.task.threadId}`);
    expect(desktopProject.body.skills).toContainEqual(expect.objectContaining({ name: "project-fixture-only", origin: "project" }));
    const route = (id: string) => `/api/bots/${id}/skills-summary`;
    const desktop = (id: string) => `/api/bots/${id}/skills`;
    const original = await api("GET", desktop(one.id));
    expect(original.status).toBe(200);
    expect(original.body.skills.find((x: any) => x.name === "enabled-report")).toMatchObject({ description: marker, source: "/private/fixture/ONLY-TEST" });
    expect((await api("GET", route(one.id))).status).toBe(403);
    expect((await api("GET", route(one.id), undefined, { "x-openmausbot-companion": "1", "x-openmausbot-companion-device": "fixture-phone" })).status).toBe(403);
    expect((await api("GET", route(one.id), undefined, {}, true)).status).toBe(401);
    expect((await api("GET", route(one.id), undefined, { authorization: "Bearer wrong" }, true)).status).toBe(401);
    expect((await api("POST", route(one.id), {}, phone, true)).status).toBe(404);
    expect((await api("GET", route(one.id) + "?threadId=" + two.threadId, undefined, phone, true)).status).toBe(400);
    expect((await api("GET", route("no-such-bot"), undefined, phone, true)).status).toBe(404);
    const result = await api("GET", route(one.id), undefined, phone, true);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(result.body).toEqual({ botId: one.id, skills: [{ name: "disabled-report", enabled: false }, { name: "enabled-report", enabled: true }], truncated: false });
    expect(JSON.stringify(result.body)).not.toContain(marker);
    expect(JSON.stringify(result.body)).not.toContain("/private");
    expect((await api("GET", route(two.id), undefined, phone, true)).body).toEqual({
      botId: two.id, skills: [{ name: "other-skill", enabled: false }], truncated: false,
    });
    // Create a real shared skill in the isolated harness, then simulate a stale installed
    // copy by changing its shared mark only. Ordinary desktop listing must repair it;
    // the new phone GET must leave all installed bytes/metadata/mtime unchanged.
    const shared = await api("POST", `/api/bots/${one.id}/skills/enabled-report/all-bots`, {});
    expect(shared.status).toBe(200);
    const skillState = (id: string) => join(fixture.info.dataDir, "skill-state", id);
    const skillFiles = (id: string) => join(fixture.info.dataDir, "workspaces", id, "skills");
    const manifest = join(skillState(two.id), "skills.json");
    const stale = JSON.parse(readFileSync(manifest, "utf8"));
    expect(stale["enabled-report"].allBots).toBeTruthy();
    stale["enabled-report"].allBots.sha256 = "stale-fixture-mark";
    writeFileSync(manifest, JSON.stringify(stale));
    const before = [fingerprint(skillState(two.id)), fingerprint(skillFiles(two.id))];
    const staleRead = await api("GET", route(two.id), undefined, phone, true);
    expect(staleRead.status).toBe(200);
    expect(staleRead.body.skills).toEqual([{ name: "enabled-report", enabled: true }, { name: "other-skill", enabled: false }]);
    expect([fingerprint(skillState(two.id)), fingerprint(skillFiles(two.id))]).toEqual(before);
    expect(readFileSync(manifest, "utf8")).toContain("stale-fixture-mark");
    expect((await api("GET", desktop(two.id))).status).toBe(200);
    expect(readFileSync(manifest, "utf8")).not.toContain("stale-fixture-mark");

    // Legacy agent-writable manifest must not be migrated or deleted by a phone read.
    // Use a harmless synthetic valid installed entry and an otherwise isolated third bot.
    const thirdSecure = join(skillState(three.id), "skills.json");
    const legacy = join(skillFiles(three.id), "skills.json");
    mkdirSync(skillFiles(three.id), { recursive: true });
    const old = JSON.parse(readFileSync(join(skillState(one.id), "skills.json"), "utf8"));
    writeFileSync(legacy, JSON.stringify({ "enabled-report": old["enabled-report"] }));
    rmSync(thirdSecure, { force: true }); // fixture only
    const legacyBefore = [fingerprint(skillState(three.id)), fingerprint(skillFiles(three.id))];
    const safeLegacy = await api("GET", route(three.id), undefined, phone, true);
    expect(safeLegacy.status).toBe(200);
    expect(safeLegacy.body.skills).toEqual([]);
    expect([fingerprint(skillState(three.id)), fingerprint(skillFiles(three.id))]).toEqual(legacyBefore);
    expect(existsSync(legacy)).toBe(true);
    expect(existsSync(thirdSecure)).toBe(false);
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>(done => proxy.close(() => done()));
    await fixture.close(); rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);
