// Modified for StartupBot. Model configuration alone cannot authorize a hosted client.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createWorkspaceAccess, entitled, loadEnterpriseLayer } from "./enterprise.ts";
import { SessionRegistry } from "./sessions.ts";

it("does not grant hosted workspace access through a model assignment or an obsolete key", async ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), "startupbot-no-portal-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const env = {
    OMB_ADMIN_URL: "https://admin.example.test", OMB_PUBLIC_URL: "https://fixture.example.test",
    OMB_ADMIN_MEMBERSHIP: "portal", OMB_ADMIN_WORKSPACE: "fixture",
    OMB_HOSTED_MODELS: JSON.stringify({ openai: ["model-fixture"] }),
  };
  await loadEnterpriseLayer({ env, licenseKey: "fixture-only" });
  expect(entitled("admin")).toBe(false);
  expect(createWorkspaceAccess({
    sessions: new SessionRegistry({ file: join(home, "sessions.json") }), cookieName: "fixture", closeSessionStreams() {}, env,
  })).toBeNull();
});
