import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { Routine } from "../shared/routines.ts";
import { checkBusinessOffer, reportSuggestions, type BusinessOfferHost } from "./business-offer.ts";

const report = { template: "invoices", days: 7 };
const choice = ["owner", "bot", "gmail", "a", report.template];
const input = {
  botId: "bot", enabled: false, access: "read-gmail", name: "  Invoices ", prompt: " List invoices. ", resultsThreadId: "chat",
  schedule: { type: "cron", expression: "0 8 * * 1-5", timeZone: "UTC" },
  businessReport: report, businessOfferKey: "business-offer:" + createHash("sha256").update(JSON.stringify(choice)).digest("hex"),
};
const account = { status: "ACTIVE", id: "a" };
const gmail = { connected: true, pending: false, status: "ACTIVE", accounts: [account] };
const inventory = { complete: true, accountProof: true, services: { gmail } };
const engine = { driverKind: "claudeAgent" };
const host: BusinessOfferHost = { inventory: async () => inventory, bot: () => engine };

it("requires proven accounts for suggestions and checks again before saving", async () => {
  expect(await reportSuggestions("bot", "owner", host)).toContainEqual(expect.objectContaining({ key: input.businessOfferKey }));
  for (const result of [{ ...inventory, accountProof: false }, { complete: true, services: inventory.services }]) {
    const stale = { ...host, inventory: async () => result };
    expect(await reportSuggestions("bot", "owner", stale)).toEqual([]);
    expect(await checkBusinessOffer(input, "owner", stale)).toBeUndefined();
  }
});

it("uses the current bot grant after inventory resolves", async () => {
  let allowed = ["a"];
  const pending = checkBusinessOffer(input, "owner", {
    ...host, bot: () => ({ ...engine, connectorScopes: { apps: { gmail: "read" }, accounts: { gmail: allowed } } }),
  });
  allowed = ["replacement"];
  expect(await pending).toBeUndefined();
});

it("requires the same owner and an unambiguous active connection, driver and read-only report", async () => {
  expect(await checkBusinessOffer(input, "other", host)).toBeUndefined();
  for (const bot of [undefined, { driverKind: "codex" }, { ...engine, composio: false }, { ...engine, connectorScopes: { apps: {} } }]) {
    expect(await checkBusinessOffer(input, "owner", { ...host, bot: () => bot })).toBeUndefined();
  }
  for (const patch of [{ enabled: true }, { access: "read-calendar" }, { businessOfferKey: "other" },
    { businessReport: { ...report, days: 2 } }, { runOnStartup: true }, { deliver: {} }]) {
    expect(await checkBusinessOffer({ ...input, ...patch }, "owner", host)).toBeUndefined();
  }
  for (const state of [{ ...inventory, complete: false }, { ...gmail, accounts: [] }, { ...gmail, pending: true },
    { ...gmail, accounts: [account, { ...account, id: "b" }] }]) {
    const result = "complete" in state ? state : { ...inventory, services: { gmail: state } };
    expect(await checkBusinessOffer(input, "owner", { ...host, inventory: async () => result })).toBeUndefined();
  }
});

it("matches stored canonical text or a translated copy without conflating destinations or periods", async () => {
  const offer = await checkBusinessOffer(input, "owner", host);
  expect(offer?.businessReport).toEqual(report);
  const existing = { ...input, name: "Invoices", prompt: "List invoices.", businessReport: undefined } as unknown as Routine;
  expect(offer?.matches(existing)).toBe(true);
  const localized = { ...existing, name: "Hóa đơn", prompt: "Liệt kê hóa đơn.", businessReport: offer!.businessReport };
  expect(offer?.matches(localized)).toBe(true);
  expect(offer?.matches({ ...localized, resultsThreadId: "other" })).toBe(false);
  expect(offer?.matches({ ...localized, businessReport: { ...localized.businessReport, days: 30 } })).toBe(false);
});
