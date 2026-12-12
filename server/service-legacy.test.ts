import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { launchdPlist, sentinelLaunchdPlist, sentinelServicePlan, sentinelSystemdService, sentinelSystemdTimer, servicePlan, systemdUnit } from "./service-unit.ts";

describe.skipIf(process.platform === "win32")("installed legacy service ownership", () => {
  let root: string, home: string, dataDir: string, out: string, tools: string, script: string;
  const repository = "https://github.com/tigerthong1102/MoonBot.git";
  const manifest = (url: string) => writeFileSync(join(root, "package.json"), JSON.stringify({ name: "openmausbot", version: "1.0.0", repository: { url }, bin: { openmausbot: "cli.js" } }));
  const execute = (line: string) => execFileSync("/bin/sh", ["-ec", line], { env: { ...process.env, PATH: tools + ":" + process.env.PATH }, encoding: "utf8" });
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "startupbot-service-")));
    home = join(root, "Owner's Home"); dataDir = join(home, "Data Folder"); out = join(home, "Sentinel Reports"); tools = join(root, "bin");
    for (const dir of [dataDir, out, tools]) mkdirSync(dir, { recursive: true });
    script = join(root, "cli.js"); writeFileSync(script, ""); manifest(repository);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps an independently installed upstream agent and uses quoted paths for the StartupBot agent", () => {
    const spec = { home, dataDir, script, node: "/usr/bin/node", serveArgs: ["--data-dir", dataDir], user: "fixture", bindsLowPorts: false };
    const oldName = "com.openmausbot.serve.plist", dir = join(home, "Library/LaunchAgents"), installed = join(dir, oldName);
    mkdirSync(dir, { recursive: true });
    const old = launchdPlist(spec).replace("ai.startupbot.serve", "com.openmausbot.serve");
    writeFileSync(installed, old); writeFileSync(join(dataDir, oldName), old);
    manifest("https://github.com/independent/upstream.git");
    const unrelated = servicePlan("darwin", dataDir, home)!;
    expect(unrelated.deactivate.join("\n")).toContain("could not be verified");
    expect(unrelated.deactivate.some(line => line.includes("com.openmausbot.serve"))).toBe(false);
    expect(unrelated.activate).toEqual([]);
    expect(unrelated.blocked).toContain("activation paused");
    expect(existsSync(unrelated.installed)).toBe(false);
    const other = join(home, "Separate Workspace");
    mkdirSync(other);
    writeFileSync(join(other, "ai.startupbot.serve.plist"), launchdPlist({ ...spec, dataDir: other, serveArgs: ["--data-dir", other] }));
    writeFileSync(join(tools, "launchctl"), "#!/bin/sh\n[ \"$1\" = print ] && exit 113\nexit 0\n", { mode: 0o700 });
    execute(servicePlan("darwin", other, home)!.activate.join("\n"));
    expect(readFileSync(unrelated.installed, "utf8")).toContain(other);
    expect(readFileSync(installed, "utf8")).toBe(old);
    manifest(repository);
    const verified = servicePlan("darwin", dataDir, home)!.deactivate.find(line => line.startsWith("if "))!;
    writeFileSync(join(tools, "launchctl"), "#!/bin/sh\nexit 113\n", { mode: 0o700 });
    writeFileSync(installed, old + "\n"); expect(execute(verified)).toContain("preserved"); expect(existsSync(installed)).toBe(true);
    writeFileSync(installed, old); execute(verified); expect(existsSync(installed)).toBe(false);
  });

  it("pauses the new Sentinel when the same workspace still has a historical Electron agent", () => {
    const dir = join(home, "Library/LaunchAgents"), name = "com.openmausbot.sentinel.plist";
    const app = "/Applications/StartupBot.app/Contents";
    const old = sentinelLaunchdPlist({ home, dataDir, out, node: app + "/MacOS/StartupBot", script: app + "/Resources/server/openmausbot.js", electronRunAsNode: true }).replace("ai.startupbot.sentinel", "com.openmausbot.sentinel");
    mkdirSync(dir, { recursive: true });
    const before = sentinelServicePlan("darwin", out, home, dataDir)!;
    writeFileSync(join(dir, name), old); writeFileSync(join(out, name), old);
    const after = sentinelServicePlan("darwin", out, home, dataDir)!;
    expect(after.blocked).toContain(join(dir, name));
    expect(after.activate).toEqual([]);
    expect(() => execute(before.activate.join("\n"))).toThrow();
    expect(existsSync(after.files[0]!.installed)).toBe(false);
    expect(readFileSync(join(dir, name), "utf8")).toBe(old);
  });

  it("binds the legacy Sentinel service and timer to the fork, selected data and reports before stopping both", () => {
    const dir = join(home, ".config/systemd/user"); mkdirSync(dir, { recursive: true });
    const service = "openmausbot-sentinel.service", timer = "openmausbot-sentinel.timer";
    const unit = sentinelSystemdService({ node: "/usr/bin/node", script, home, dataDir, out }).replace("startupbot service install", "openmausbot service install");
    const schedule = sentinelSystemdTimer().replace("startupbot service install", "openmausbot service install");
    for (const base of [dir, out]) { writeFileSync(join(base, service), unit); writeFileSync(join(base, timer), schedule); }
    const plan = (data: string) => sentinelServicePlan("linux", out, home, data)!;
    expect(plan(join(home, "Other Data")).blocked).toContain("activation paused");
    const verified = plan(dataDir).deactivate.find(line => line.startsWith("if "))!;
    expect(verified).toContain("disable --now openmausbot-sentinel.timer && systemctl --user stop openmausbot-sentinel.service");
    const manager = join(tools, "systemctl");
    writeFileSync(manager, "#!/bin/sh\ncase $4 in FragmentPath) echo /unrelated/unit ;; esac\n", { mode: 0o700 });
    expect(execute(verified)).toContain("preserved");
    expect(readFileSync(join(dir, timer), "utf8")).toBe(schedule);
    // Simulate the selected user's systemd registry and retain its stop order.
    const run = `#!/bin/sh\ncase $4 in FragmentPath) printf '%s/%s\\n' "$UNIT_DIR" "$6" ;; esac\nprintf '%s\\n' "$*" >> "$UNIT_DIR/calls"\n`;
    writeFileSync(manager, run);
    execFileSync("/bin/sh", ["-ec", verified], { env: { ...process.env, PATH: tools + ":" + process.env.PATH, UNIT_DIR: dir } });
    expect(existsSync(join(dir, timer))).toBe(false);
    expect(existsSync(join(dir, service))).toBe(false);
    expect(readFileSync(join(dir, "calls"), "utf8")).toContain("--user disable --now openmausbot-sentinel.timer\n--user stop openmausbot-sentinel.service");
    writeFileSync(join(dir, service), unit);
    writeFileSync(join(dir, timer), schedule + "Unit=some-other.service\n");
    expect(plan(dataDir).blocked).toContain("activation paused");
    expect(readFileSync(join(dir, service), "utf8")).toBe(unit);
    expect(systemdUnit({ home, dataDir, script, node: "/usr/bin/node", user: "fixture", bindsLowPorts: false, serveArgs: ["--data-dir", dataDir] })).toContain(`Environment="OMB_DATA_DIR=${dataDir}"`);
  });
});
