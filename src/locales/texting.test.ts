import { expect, it } from "vitest";
import { shippedLanguages } from "../../shared/localization/languages";
import { en, loadLocalePack, type LocaleKey } from "./index";

const linqCopy = [
  "line.subtitle", "line.notice", "line.failed", "line.connect", "line.inventory", "line.inventoryDenied", "line.setup",
  "line.agree", "line.accepted", "line.delivered", "imessage.changed",
] satisfies LocaleKey[];

const disclosures = [
  ...linqCopy, "line.skipped", "imessage.uncertain", "imessage.ownerOnly", "cloudAccount.signInAgain", "botAddress.denied", "botAddress.grantRead",
  "line.awaitingFirst", "line.proofMissing", "line.charge", "line.fallback", "line.consent",
  "line.order", "line.start", "imessage.stop", "botAddress.managedAccept", "botAddress.managedDetails",
  "botAddress.shared", "botAddress.sharedScope", "botAddress.sharedApproved", "botAddress.sharedRefresh",
  "botAddress.noPassword", "botAddress.routines", "botAddress.watch", "botAddress.interrupted", "botAddress.checkAccess", "botAddress.active", "botAddress.pause",
] satisfies LocaleKey[];

it.each(shippedLanguages)("localizes owner restrictions, delivery, billing, sharing and consent in $id", async ({ id }) => {
  const pack = await loadLocalePack(id);
  for (const key of disclosures) {
    expect(pack?.[key]?.trim(), key).toBeTruthy();
    if (id !== "en") expect(pack?.[key], key).not.toBe(en[key]);
  }
  expect(pack?.["botAddress.routines"]).toContain("email.received");
  expect(pack?.["botAddress.routines"]).toMatch(/20|۲۰/u);
  expect(pack?.["botAddress.watch"]).toContain("{name}");
  expect(pack?.["botAddress.checkAccess"]).toContain("{time}");
  expect(pack?.["botAddress.grantRead"]).toContain("{bot}");
  expect(pack?.["botAddress.sharedScope"]).toContain("{bot}");
  for (const key of linqCopy) {
    expect(pack?.[key], key).toContain("Linq");
    expect(pack?.[key], key).not.toContain("Photon");
  }
  for (const marker of ["LINQ_API_KEY", "STARTUPBOT_LINQ_POOL", "E.164"]) {
    expect(pack?.["line.setup"]).toContain(marker);
  }
  expect(pack?.["line.notice"]).toContain("iMessage");
  expect(pack?.["line.subtitle"]).toContain("{bot}");
  expect(pack?.["line.accepted"]).not.toEqual(pack?.["line.delivered"]);
  for (const marker of ["ALLOW SMS", "RCS", "iMessage"]) {
    expect(pack?.["line.fallback"]).toContain(marker);
  }
  for (const marker of ["{peer}", "{model}", "STOP", "iMessage", "SMS", "RCS"]) {
    expect(pack?.["line.consent"]).toContain(marker);
  }
});
