import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../ledger.mjs";
import { bindIssuer } from "./consumption.mjs";
import { periods } from "./periods.mjs";
import { SandboxInvitations, stagingAudience } from "./enrollment.mjs";

const policy = {
  environment: "sandbox",
  admin: "admin",
  accounts: "https://identity.example.org",
  invitedEmails: ["one@example.org", "two@example.org", "three@example.org"],
};
const init = (t) => {
  const s = periods(new Ledger(":memory:"), "sandbox");
  t.after(() => s.db.close());
  bindIssuer(s, policy.accounts);
  const owners = new SandboxInvitations(s, policy);
  const accept = (id, email, address = email) => s.ledger.tx(() => owners.accept({ id, email }, address));
  return { s, owners, accept };
};

test("an invitation is consumed only in the successful sign-in transaction", (t) => {
  const { s, owners, accept } = init(t);
  const [email, second] = policy.invitedEmails;
  assert.throws(
    () =>
      s.ledger.tx(() => {
        owners.accept({ id: "first", email }, email);
        throw new Error("session_failed");
      }),
    /session_failed/,
  );
  assert.equal(owners.includes("first"), false);
  accept("first", email.toUpperCase());
  accept("first", email);
  assert.throws(() => accept("another", email), /staging_only/);
  assert.throws(() => accept("wrong", second, email), /staging_only/);
  assert.throws(() => accept("admin", second), /staging_only/);
  assert.throws(() => accept("unknown", "other@example.org"), /staging_only/);
  assert.deepEqual(
    owners.map((x) => x),
    ["first"],
  );
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 0);
  const again = new SandboxInvitations(s, { ...policy, invitedEmails: [...policy.invitedEmails].reverse() });
  assert.equal(again.includes("first"), true);
  assert.equal(JSON.stringify(s.all("SELECT * FROM ai_invitations")).includes("@"), false);
});

test("restart keeps the same issuer, admin separation and exact invitation list", (t) => {
  const { s, accept } = init(t);
  accept("owner", policy.invitedEmails[0]);
  for (const patch of [
    { accounts: "https://different.example.org" },
    { admin: "owner" },
    { environment: "live" },
    { invitedEmails: [...policy.invitedEmails.slice(0, 2), "new@example.org"] },
  ])
    assert.throws(
      () => new SandboxInvitations(s, { ...policy, ...patch }),
      /staging_only|invitation_changed|issuer_changed/,
    );
});

test("fixed account IDs and first-signup invitations are mutually exclusive", () => {
  const owners = ["a", "b", "c"];
  assert.deepEqual(stagingAudience({ admin: "admin", owners }), owners);
  assert.throws(() => stagingAudience({ ...policy, owners }), /identities/);
  for (const invitedEmails of [
    [],
    ["x"],
    ["a@example.org", "A@example.org", "b@example.org"],
    [...policy.invitedEmails, "four@example.org"],
  ])
    assert.throws(() => stagingAudience({ ...policy, invitedEmails }), /identities/);
});
