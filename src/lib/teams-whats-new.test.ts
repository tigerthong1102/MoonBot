// Modified for StartupBot.
import { describe, expect, it } from "vitest";
import type { CloudAccountState } from "../../electron/cloud-account.mjs";
import { createTeamAction } from "./teams-whats-new";

const anywhere = { team: false, account: null, canAddCloud: false, branded: false, organization: false, promotions: true, remote: false };
const verified = { status: "connected", account: { id: "a", email: "ada@example.com" }, verifiedAt: Date.now(), verifiedUntil: Date.now() + 60_000 };
const ownPlan = { ...verified, entitlement: { plan: "pro", tier: "pro", status: "active", expiresAt: null, version: 1 } } as CloudAccountState;
const inTeam = { ...ownPlan, teams: [{ id: "t" }] } as unknown as CloudAccountState;

describe("the account menu's Create a team", () => {
  it("offers Add a Cloud only for an existing personal plan with an in-app bridge", () => {
    expect(createTeamAction(anywhere)).toBeNull();
    expect(createTeamAction({ ...anywhere, account: ownPlan, canAddCloud: true })).toEqual({ inApp: true });
    expect(createTeamAction({ ...anywhere, account: ownPlan, canAddCloud: false })).toBeNull();
  });

  it("is not offered to someone in a team, nor where What's new keeps the slide out", () => {
    for (const patch of [{ team: true }, { account: inTeam }, { branded: true }, { organization: true }, { organization: null }, { promotions: false }, { remote: true }]) {
      expect(createTeamAction({ ...anywhere, ...patch }), JSON.stringify(patch)).toBeNull();
    }
  });
});
