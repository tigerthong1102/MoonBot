import { expect, it } from "vitest";
import { shippedLanguages } from "../../shared/localization/languages";
import { en, loadLocalePack, type LocaleKey } from "./index";

const disclosures = [
  "imessage.ownerOnly", "cloudAccount.signInAgain", "botAddress.denied", "line.awaitingFirst", "line.proofMissing", "line.accepted", "line.delivered",
  "line.agree", "line.notice", "line.charge", "line.fallback", "line.consent",
  "line.order", "line.start", "imessage.stop", "botAddress.managedAccept", "botAddress.managedDetails",
  "botAddress.shared", "botAddress.sharedScope", "botAddress.sharedApproved", "botAddress.sharedRefresh",
  "botAddress.noPassword", "botAddress.routines", "botAddress.watch", "botAddress.active", "botAddress.pause",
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
  expect(pack?.["botAddress.sharedScope"]).toContain("{bot}");
  expect(pack?.["line.fallback"]).toContain("ALLOW SMS");
  for (const marker of ["{peer}", "{model}", "STOP", "iMessage", "SMS", "RCS"]) {
    expect(pack?.["line.consent"]).toContain(marker);
  }
});
