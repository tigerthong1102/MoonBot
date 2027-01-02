import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { baselineCommit, baselineImages, macUpgradeProbeProgress, sanitizedUpgradeFailure, validateMacUpgradeHost, verifyUpgradeResult } from "./smoke-macos-upgrade.mjs";
import { macUpgradeIsolation } from "./smoke-desktop-fixture.mjs";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

describe("StartupBot internal distribution boundary", () => {
  it("requires manual dispatch and grants no publication permission", () => {
    const workflow = parse(read(".github/workflows/package-linux.yml"));
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.on.workflow_dispatch.inputs.macos_runner.options).toEqual(["macos-26-intel", "macos-26"]);
    expect(workflow.jobs.macos["runs-on"]).toBe("${{ inputs.macos_runner || 'macos-26-intel' }}");
    expect(workflow.jobs.macos["timeout-minutes"]).toBe("${{ inputs.macos_runner == 'macos-26' && 100 || 130 }}");
    expect(workflow.jobs.package.if).toBe("${{ !inputs.desktop && !inputs.mobile && !inputs.upgrade_baseline }}");
    const upgrade = workflow.jobs["windows-upgrade"];
    expect(upgrade.if).toBe("${{ inputs.upgrade_baseline != '' }}");
    expect(JSON.stringify(upgrade)).not.toMatch(/secrets\.|gh release|packages:\s*write|contents:\s*write/);
    expect(upgrade.steps.filter((step: { run?: string }) => step.run?.includes("electron-builder")).every((step: { run: string }) => step.run.includes("--publish never"))).toBe(true);
    expect(upgrade.steps.find((step: { name?: string }) => step.name === "Create closed baseline fixture and test candidate twice").run).toContain("smoke-upgrade-profile.mjs");
    for (const name of ["macos", "windows"]) {
      const job = workflow.jobs[name];
      expect(job.if).toBe(`inputs.desktop && (inputs.desktop_os == 'all' || inputs.desktop_os == '${name}')`);
      expect(JSON.stringify(job)).not.toMatch(/secrets\.|gh release|packages:\s*write|contents:\s*write/);
      expect(job.steps.find((step: { run?: string }) => step.run?.includes("electron-builder")).run).toContain("--publish never");
      expect(job.steps.find((step: { run?: string }) => step.run?.includes("smoke-browser-bundle.mjs")).run).not.toContain("--resources release/");
      const smoke = job.steps.findIndex((step: { run?: string }) => step.run?.includes("smoke-internal-desktop.mjs"));
      const metadata = job.steps.findIndex((step: { run?: string }) => step.run?.includes("internal-build-metadata.mjs"));
      const upload = job.steps.findIndex((step: { uses?: string }) => step.uses?.startsWith("actions/upload-artifact"));
      expect(smoke).toBeGreaterThan(-1);
      expect(metadata).toBeGreaterThan(smoke);
      expect(upload).toBeGreaterThan(metadata);
      expect(job.steps[upload].if).toBeUndefined();
    }
  });

  it("checks the selected mobile mode and staged packages before distribution", () => {
    const workflow = parse(read(".github/workflows/package-linux.yml"));
    expect(workflow.on.workflow_dispatch.inputs.mobile_mode).toMatchObject({
      options: ["standalone", "pairing-only"], default: "standalone",
    });
    for (const target of ["android", "ios", "ios-device"]) {
      const job = workflow.jobs[target];
      expect(job.env.MOBILE_MODE).toBe("${{ inputs.mobile_mode }}");
      expect(job.env.STARTUPBOT_MOBILE_ORIGIN).toContain("inputs.mobile_mode == 'standalone' && vars.STARTUPBOT_MOBILE_PILOT_ORIGIN");
      const steps = job.steps as { run?: string; uses?: string; if?: string; with?: { name: string } }[];
      const config = steps.findIndex(step => step.run === "python3 scripts/mobile_package_origin.py config");
      const firebase = steps.filter(step => JSON.stringify(step).includes("secrets.STARTUPBOT_FIREBASE_"));
      expect(firebase).toHaveLength(1);
      expect(firebase[0].if).toBe("github.ref == 'refs/heads/main' && steps.mobile_checkout.outputs.commit == github.sha");
      expect(firebase[0].run).toBe("python3 scripts/stage-firebase-ci.py " + target);
      expect(JSON.stringify(job.env)).not.toContain("secrets.");
      const verify = steps.findIndex(step => step.run?.trim().endsWith("scripts/mobile_package_origin.py " + target));
      expect(config).toBeGreaterThan(-1);
      expect(verify).toBeGreaterThan(config);
      const uploads = steps.filter(step => step.uses?.startsWith("actions/upload-artifact") && !step.if);
      expect(uploads.length).toBeGreaterThan(0);
      for (const step of uploads) {
        expect(steps.indexOf(step)).toBeGreaterThan(verify);
        expect(step.with?.name).toContain("${{ inputs.mobile_mode }}-${{ steps.mobile_checkout.outputs.commit }}");
      }
    }
  });

  it("verifies lossless payloads and gives each Mac architecture a separate download", () => {
    const workflow = parse(read(".github/workflows/package-linux.yml"));
    const mac = workflow.jobs.macos.steps;
    const compression = mac.findIndex((step: { run?: string }) => step.run?.includes("compress-mac-images.mjs"));
    const install = mac.findIndex((step: { name?: string }) => step.name === "Test the installed DMG on its native host");
    expect(compression).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(compression);
    expect(mac[install].run).toContain("package-payload.mjs");
    const uploads = mac.filter((step: { uses?: string; if?: string }) => step.uses?.startsWith("actions/upload-artifact") && !step.if);
    expect(uploads.map((step: { with: { path: string } }) => step.with.path)).toEqual(["release/downloads/arm64/", "release/downloads/x64/"]);
    expect(uploads.every((step: { with: { "compression-level": number } }) => step.with["compression-level"] === 0)).toBe(true);
    expect(workflow.jobs.windows.steps.find((step: { name?: string }) => step.name === "Install EXE and test the installed application").run).toContain("package-payload.mjs");
  });

  it("opts in to a native Mac upgrade without publishing a copied profile or changing existing gates", () => {
    const workflow = parse(read(".github/workflows/package-linux.yml"));
    expect(workflow.on.workflow_dispatch.inputs.macos_upgrade).toMatchObject({ type: "boolean", default: false, required: false });
    const steps = workflow.jobs.macos.steps;
    const checkout = steps.find((step: { with?: { path?: string } }) => step.with?.path === ".mac-upgrade-baseline");
    expect(checkout.if).toBe("inputs.macos_upgrade");
    expect(checkout.with).toMatchObject({ ref: baselineCommit, "persist-credentials": false });
    const upgrade = steps.findIndex((step: { run?: string }) => step.run === "node scripts/smoke-macos-upgrade.mjs");
    expect(steps[upgrade].if).toBe("inputs.macos_upgrade");
    const preflight = steps.findIndex((step: { run?: string }) => step.run === "node scripts/smoke-macos-upgrade.mjs --preflight-only");
    expect(steps[preflight].if).toBe("inputs.macos_upgrade");
    expect(steps[preflight].env).toEqual(steps[upgrade].env);
    expect(preflight).toBeGreaterThan(steps.findIndex((step: { uses?: string }) => step.uses?.startsWith("actions/setup-node")));
    expect(preflight).toBeLessThan(steps.findIndex((step: { run?: string }) => step.run === "pnpm install --frozen-lockfile"));
    expect(steps[upgrade].env).toEqual({ MAC_UPGRADE_HEAD: "${{ steps.desktop_checkout.outputs.commit }}",
      MAC_UPGRADE_REQUESTED_HEAD: "${{ inputs.ref }}", MAC_UPGRADE_WORKFLOW_HEAD: "${{ github.sha }}",
      MAC_UPGRADE_DESKTOP: "${{ inputs.desktop }}", MAC_UPGRADE_DESKTOP_OS: "${{ inputs.desktop_os }}", MAC_UPGRADE_MOBILE: "${{ inputs.mobile }}" });
    expect(upgrade).toBeGreaterThan(steps.findIndex((step: { run?: string }) => step.run?.includes("smoke-packaged-server.mjs")));
    expect(upgrade).toBeLessThan(steps.findIndex((step: { run?: string }) => step.run?.includes("internal-build-metadata.mjs")));
    expect(JSON.stringify(workflow.jobs["windows-upgrade"])).not.toContain("macos_upgrade");
    const script = read("scripts/smoke-macos-upgrade.mjs");
    expect(script).toContain("release/internal/smoke/macos-upgrade.json");
    expect(script).not.toContain("--baseline-scratch");
    expect(script).not.toContain("actions/upload-artifact");
  });

  it.each(["x64", "arm64"] as const)("requires exact hosted candidate, native architecture and a pinned baseline (%s)", arch => {
    const head = "2".repeat(40);
    const env = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_OS: "macOS", GITHUB_REPOSITORY: "tigerthong1102/MoonBot",
      RUNNER_ARCH: arch === "x64" ? "X64" : "ARM64", MAC_UPGRADE_HEAD: head, MAC_UPGRADE_REQUESTED_HEAD: head, MAC_UPGRADE_WORKFLOW_HEAD: head,
      MAC_UPGRADE_DESKTOP: "true", MAC_UPGRADE_DESKTOP_OS: "macos", MAC_UPGRADE_MOBILE: "false" };
    expect(validateMacUpgradeHost(env, "darwin", arch, head)).toEqual(baselineImages[arch]);
    expect(baselineImages[arch]).toEqual(arch === "x64" ? {
      arch: "x86_64", bytes: 248455273, sha256: "37529d1b97c7ebe0be607d7d469de8d584babbccbcd20068a89b4b6a0e6be3ab",
    } : { arch: "arm64", bytes: 233747088, sha256: "f9d495852733b9cc84ff6bde5d05dd98bbdafe982ad1ae2b2c7b1ff69731c080" });
    for (const override of [{ RUNNER_ENVIRONMENT: "self-hosted" }, { GITHUB_REPOSITORY: "other/MoonBot" }, { MAC_UPGRADE_REQUESTED_HEAD: "" },
      { MAC_UPGRADE_HEAD: "3".repeat(40) }, { MAC_UPGRADE_WORKFLOW_HEAD: "3".repeat(40) }, { RUNNER_ARCH: "X86" },
      { MAC_UPGRADE_DESKTOP: "false" }, { MAC_UPGRADE_DESKTOP_OS: "all" }, { MAC_UPGRADE_MOBILE: "true" }]) {
      expect(() => validateMacUpgradeHost({ ...env, ...override }, "darwin", arch, head)).toThrow();
    }
    expect(() => validateMacUpgradeHost(env, "linux", arch, head)).toThrow();
  });

  it("reports only allowlisted diagnostics without logging arbitrary profile or credential text", () => {
    const secret = "untrusted credential text";
    expect(sanitizedUpgradeFailure({ stderr: "Timed out waiting for the restored appearance choice: " + secret, status: 1, code: "ERR_ASSERTION" }))
      .toEqual({ assertion: false, exitStatus: 1, code: "ERR_ASSERTION", signal: null, waiting: "the restored appearance choice" });
    expect(JSON.stringify(sanitizedUpgradeFailure({ message: secret, stderr: secret, code: secret, signal: secret }))).not.toContain(secret);
  });

  it("retains only bounded sandbox progress and the asynchronous child-process exit status", () => {
    const stdout = [
      "MAC_UPGRADE_PROBE parent identity ok", "MAC_UPGRADE_PROBE parent loopback connected",
      "MAC_UPGRADE_PROBE child nonloopback connected", "MAC_UPGRADE_PROBE parent child-exit exit-1",
      "MAC_UPGRADE_PROBE parent nonloopback PRIVATESECRET",
      "MAC_UPGRADE_PROBE child arbitrary SECRET", "private/path/token",
    ].join("\n");
    expect(sanitizedUpgradeFailure({ code: 1, offlineStep: "launch-probe", stdout, stderr: "sandbox_apply: PRIVATESECRET",
      unexpectedConnection: true, outsideUnchanged: true })).toEqual({
      assertion: false, exitStatus: 1, code: null, signal: null, waiting: null, offlineStep: "launch-probe",
      proof: { parent: { step: "child-exit", outcome: "exit-1" }, child: { step: "nonloopback", outcome: "connected" } },
      sandboxDiagnostic: "sandbox_apply", unexpectedConnection: true, outsideUnchanged: true,
    });
    expect(macUpgradeProbeProgress("MAC_UPGRADE_PROBE parent complete ok\nMAC_UPGRADE_PROBE child complete ok"))
      .toEqual({ parent: { step: "complete", outcome: "ok" }, child: { step: "complete", outcome: "ok" } });
    expect(JSON.stringify(sanitizedUpgradeFailure({ code: "PRIVATESECRET", stdout, offlineStep: "launch-probe" }))).not.toMatch(/PRIVATESECRET|private\/path\/token/);
    expect(sanitizedUpgradeFailure({ status: 1, stderr: "Renderer evaluation at smoke-desktop-restart.mjs:119:4: PRIVATESECRET" }))
      .toEqual({ assertion: false, exitStatus: 1, code: null, signal: null, waiting: null, rendererStep: "smoke-desktop-restart.mjs:119:4" });
  });

  it("requires both real restart receipts to preserve the baseline state", () => {
    const expected = { messageId: "fixture-message" };
    const restart = { status: "PASS", sameBotAndThread: true, workRequestId: expected.messageId, noReplayObservedMs: 3000,
      fileRetained: true, fullAccessRetained: true, theme: "PASS", workspace: "PASS" };
    const result = { status: "PASS", first: restart, second: restart };
    expect(() => verifyUpgradeResult(result, expected)).not.toThrow();
    for (const key of Object.keys(restart)) {
      for (const phase of ["first", "second"]) {
        expect(() => verifyUpgradeResult({ ...result, [phase]: { ...restart, [key]: null } }, expected)).toThrow();
      }
    }
    expect(() => verifyUpgradeResult({ ...result, second: null }, expected)).toThrow();
    expect(() => verifyUpgradeResult(result, { messageId: "" })).toThrow();
  });

  it("uses mocked Keychain and disables telemetry only for the isolated Mac upgrade", () => {
    expect(macUpgradeIsolation({}, "darwin")).toEqual({ args: [], env: {} });
    expect(() => macUpgradeIsolation({ OMB_MAC_UPGRADE_QA: "1" }, "darwin")).toThrow();
    const env = { OMB_MAC_UPGRADE_QA: "1", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", CI: "true",
      OMB_MAC_UPGRADE_ROOT: "/fixture", HOME: "/fixture/home", TMPDIR: "/fixture/tmp", SECRET: "not forwarded" };
    const isolated = macUpgradeIsolation(env, "darwin");
    expect(isolated.args).toContain("--use-mock-keychain");
    expect(isolated.stageRoot).toBe("/fixture/tmp");
    expect(isolated.env).toMatchObject({ DO_NOT_TRACK: "1", OMB_TELEMETRY: "0", OMB_DAILY_CHECKIN: "0",
      STARTUPBOT_ANALYTICS_EXCLUDE: "1", OMB_DISABLE_ANNOUNCEMENTS: "1", OMB_DISABLE_MODEL_MANIFEST_FETCH: "1" });
    expect(isolated.env).not.toHaveProperty("SECRET");
    expect(() => macUpgradeIsolation({ ...env, HOME: "/Users/runner" }, "darwin")).toThrow();
    expect(() => macUpgradeIsolation(env, "win32")).toThrow();
  });

  it("uses independent identity and the supplied logo without changing upstream attribution", () => {
    const builder = parse(read("electron-builder.yml"));
    const internal = parse(read("electron-builder.internal.yml"));
    expect(builder.appId).toBe("ai.startupbot.desktop");
    expect(builder.productName).toBe("StartupBot");
    expect(builder.mac.icon).toBe("build/startupbot.icns");
    expect(builder.win.icon).toBe("build/startupbot.ico");
    expect(internal.extraMetadata.name).toBe("startupbot");
    expect(internal.extraMetadata.homepage).toBe("https://startupbot.ai");
    expect(internal.mac.identity).toBe("-");
    expect(internal.dmg.sign).toBe(false);
    expect(internal.compression).toBe("maximum");
    expect(internal.nsis.differentialPackage).toBe(false);
    expect(builder.nsis.differentialPackage).toBeUndefined();
    expect(internal.dmg.format).toBe("UDZO");
    expect(builder.extraResources).toEqual(expect.arrayContaining([
      { from: "LICENSE", to: "licenses/OpenMausBot-LICENSE.txt" },
      { from: "NOTICE", to: "licenses/OpenMausBot-NOTICE.txt" },
    ]));
    expect(builder.publish).toEqual([{ provider: "github", owner: "tigerthong1102", repo: "MoonBot" }]);
  });
});
