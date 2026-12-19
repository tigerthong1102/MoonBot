// Modified for StartupBot. The OSS server refuses the remote requests in hosted-oss.test.ts.
import { expect, it } from "vitest";
import { hostedWorkspaceConfigured, workspaceMembership } from "./enterprise.ts";

it.each(["OMB_ADMIN_WORKSPACE", "OMB_ADMIN_URL", "OMB_ADMIN_MEMBERSHIP"])(
  "does not reopen pairing for partial or empty %s", (setting) => {
    for (const value of ["", "fixture"]) {
      const env = { [setting]: value };
      expect(hostedWorkspaceConfigured(env)).toBe(true);
      expect(workspaceMembership(env).pairingCodes).toBe(false);
    }
  },
);

it("preserves standalone pairing and keeps portal membership under its configured authority", () => {
  expect(workspaceMembership({})).toEqual({ authority: "local", pairingCodes: true });
  expect(workspaceMembership({
    OMB_ADMIN_URL: "https://admin.example.test", OMB_ADMIN_WORKSPACE: "fixture",
    OMB_PUBLIC_URL: "https://fixture.example.test", OMB_ADMIN_MEMBERSHIP: "portal",
  })).toMatchObject({ authority: "portal", pairingCodes: false });
});
